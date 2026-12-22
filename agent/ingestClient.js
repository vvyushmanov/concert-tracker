/*
 * ingestClient.js — push scraped concerts to the backend's POST /api/ingest.
 *
 * Async delivery: the agent pushes ONE batch per scraped page (pushBatch) with a
 * client batchId; the endpoint durably ENQUEUES it and returns 202 immediately,
 * and a backend worker drains the queue. So a push is now a fast enqueue, not a
 * minutes-long synchronous write — short timeout, with retries on transient
 * failure. Idempotent: re-sending the same batchId is a no-op server-side.
 *
 * Outbound only: the agent never listens. Uses the global fetch in Electron's
 * Node runtime (Node 18+). Pure (no Electron import) so it can be unit-tested
 * against the live route from plain node.
 */

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** POST a JSON body to the ingest URL with a Bearer token. Returns {status, json}. */
async function postJson(body, opts) {
  const { url, token } = opts || {};
  const timeoutMs = (opts && opts.timeoutMs) || 30000; // enqueue is fast; no long synchronous write

  if (!url) throw new Error('ingestUrl not configured');
  if (!token) throw new Error('ingestToken not configured');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 500) }; }
    return { status: res.status, json };
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error(`ingest timed out after ${timeoutMs}ms`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Why a 200/202 reply is not an acknowledgement of this batch, or null if it is.
 * A proxy or sign-in page can answer 200 with HTML; only the route's own JSON
 * ({accepted: true, batchId}) means the batch is queued.
 */
function ackProblem(json, batchId) {
  if (!json || json.accepted !== true) {
    const raw = json && typeof json.raw === 'string' ? ` (body: ${json.raw.slice(0, 80).replace(/\s+/g, ' ')})` : '';
    return `reply is not an ingest acknowledgement${raw}`;
  }
  if (batchId && json.batchId !== batchId) return `acknowledged batch ${JSON.stringify(json.batchId)}, sent ${JSON.stringify(batchId)}`;
  return null;
}

/**
 * Enqueue one batch of concerts (a scraped page). Retries on transient failures
 * (network error, 5xx, 429); a 4xx (bad token/body) fails fast. A 202/200 means
 * accepted — including an idempotent duplicate of a batchId already queued/done.
 *
 * @param {Array<object>} concerts
 * @param {{url:string, token:string, batchId?:string, source?:string, timeoutMs?:number, maxRetries?:number}} opts
 * @returns {Promise<object>} backend JSON ({accepted, batchId, status, received})
 */
async function pushBatch(concerts, opts) {
  const { url, token, batchId, source } = opts || {};
  if (!url) throw new Error('ingestUrl not configured');
  if (!token) throw new Error('ingestToken not configured');
  if (!Array.isArray(concerts)) throw new Error('concerts must be an array');
  const maxRetries = (opts && opts.maxRetries != null) ? opts.maxRetries : 3;
  const body = { batchId, source, concerts };

  let attempt = 0;
  let lastErr;
  while (attempt <= maxRetries) {
    try {
      const { status, json } = await postJson(body, opts);
      if (status === 202 || status === 200) {
        const problem = ackProblem(json, batchId);
        if (!problem) return json; // accepted (or idempotent dup)
        // Not the ingest route answering (a login page, a proxy): retrying the
        // same URL won't change that, and treating it as delivered loses the page.
        const err = new Error(`ingest not acknowledged: HTTP ${status}, ${problem}`);
        err.status = 422;
        throw err;
      }
      if (status >= 400 && status < 500 && status !== 429) {
        const detail = json && (json.error || json.detail) ? `${json.error || ''} ${json.detail || ''}`.trim() : '';
        const err = new Error(`ingest rejected: HTTP ${status}${detail ? ' — ' + detail : ''}`);
        err.status = status;
        throw err; // client error — do not retry
      }
      lastErr = new Error(`ingest transient HTTP ${status}`); // 5xx / 429 — retry
    } catch (e) {
      if (e && e.status && e.status >= 400 && e.status < 500 && e.status !== 429) throw e; // non-retryable
      lastErr = e;
    }
    attempt += 1;
    if (attempt <= maxRetries) await wait(500 * attempt); // linear backoff: 0.5s, 1s, 1.5s
  }
  throw lastErr || new Error('pushBatch failed');
}

/**
 * Which countries users have active in the web app: GET <ingestUrl>/countries, tried up to
 * 3 times. Anything but a list of country codes is an error: a web app without the route
 * answers 404, a proxy or a sign-in page 200 with HTML. The error is `temporary` if the
 * web app couldn't be reached or answered 5xx.
 * @param {{url:string, token:string, timeoutMs?:number}} opts
 * @returns {Promise<string[]>} lower-case codes; empty = nobody has any
 */
async function fetchUserCountries({ url, token, timeoutMs = 10000 }) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await wait(500 * attempt);
    let res;
    let text;
    try {
      res = await fetch(`${url.replace(/\/+$/, '')}/countries`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (e) { lastErr = e; continue; }
    if (res.status >= 500) { lastErr = new Error(`HTTP ${res.status}`); continue; }
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    let codes;
    try { codes = JSON.parse(text).countries; } catch { /* not JSON, or not an object */ }
    if (!Array.isArray(codes) || !codes.every((c) => typeof c === 'string')) throw new Error('the reply is not a list of countries');
    // The site's pages are keyed by two-letter codes: another one can't be crawled.
    return [...new Set(codes.map((c) => c.toLowerCase()))].filter((c) => /^[a-z]{2}$/.test(c));
  }
  throw Object.assign(new Error(lastErr.message), { temporary: true });
}

/**
 * Back-compat: push a bare array of concerts as a single batch (the server
 * assigns a batchId). Kept for non-agent callers / smoke tests.
 */
function postConcerts(concerts, opts) {
  return pushBatch(concerts, opts);
}

module.exports = {
  ackProblem, pushBatch, postConcerts, fetchUserCountries };
