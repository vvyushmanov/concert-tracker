/*
 * metrics.js — Prometheus text metrics for the agent, served on a tiny http
 * listener (CM_METRICS_PORT, default 9464; 0/off disables). No dependency.
 *
 * State lives in a createMetrics() instance so the counter logic and the text
 * rendering are testable without Electron; main.js uses the shared `metrics`
 * singleton. Labels are fixed strings only: never URLs, tokens or error text.
 */
const http = require('http');
const net = require('net');
const { createHash, timingSafeEqual } = require('crypto');

const RESULTS = ['complete', 'partial', 'failed'];

function createMetrics(now = () => Date.now()) {
  const s = {
    awaiting: 0,
    verificationTimeouts: 0,
    runs: { complete: 0, partial: 0, failed: 0 },
    lastCompleteTs: null,
    pagesPushed: 0,
    pushFailures: 0,
    running: 0,
    outboxPages: 0,
    outboxOldestTs: null,
    scheduleFailures: 0,
    nextRunTs: null,
  };
  const seconds = (ms) => (ms == null ? null : Math.floor(ms / 1000));
  return {
    state: s,
    verificationStarted() { s.awaiting = 1; },
    verificationEnded(how) {
      s.awaiting = 0;
      if (how === 'timeout') s.verificationTimeouts += 1;
    },
    crawlStarted() { s.running = 1; },
    /** result: 'complete' | 'partial' | 'failed' */
    crawlEnded(result) {
      s.running = 0;
      if (!RESULTS.includes(result)) return;
      s.runs[result] += 1;
      if (result === 'complete') s.lastCompleteTs = Math.floor(now() / 1000);
    },
    pagePushed() { s.pagesPushed += 1; },
    pagePushFailed() { s.pushFailures += 1; },
    /** oldest: when the page waiting longest was scraped, in ms; null = the outbox is empty. */
    outbox(pages, oldest) { s.outboxPages = pages; s.outboxOldestTs = seconds(oldest); },
    /** failures: scheduled runs failed in a row; nextRunAt: Date, or null = no schedule. */
    schedule(failures, nextRunAt) { s.scheduleFailures = failures; s.nextRunTs = seconds(nextRunAt && nextRunAt.getTime()); },
    render() { return renderMetrics(s); },
  };
}

function renderMetrics(s) {
  const out = [];
  const metric = (name, type, help, samples) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const x of samples) out.push(x);
  };
  metric('agent_awaiting_verification', 'gauge',
    '1 while the crawl is paused waiting for a verification or sign-in page to be passed.',
    [`agent_awaiting_verification ${s.awaiting}`]);
  metric('agent_verification_timeouts_total', 'counter',
    'Pauses that timed out without the verification being passed.',
    [`agent_verification_timeouts_total ${s.verificationTimeouts}`]);
  metric('agent_crawl_runs_total', 'counter',
    'Finished crawl runs by result (complete: every country done, nothing given up on).',
    RESULTS.map((r) => `agent_crawl_runs_total{result="${r}"} ${s.runs[r]}`));
  if (s.lastCompleteTs != null) {
    metric('agent_last_complete_crawl_timestamp_seconds', 'gauge',
      'Unix time the last complete crawl finished.',
      [`agent_last_complete_crawl_timestamp_seconds ${s.lastCompleteTs}`]);
  }
  metric('agent_pages_pushed_total', 'counter',
    'Page batches pushed to the web app.', [`agent_pages_pushed_total ${s.pagesPushed}`]);
  metric('agent_page_push_failures_total', 'counter',
    'Page batches the web app did not take when they were scraped; they wait in the outbox.', [`agent_page_push_failures_total ${s.pushFailures}`]);
  metric('agent_outbox_pages', 'gauge',
    'Page batches waiting to be pushed.', [`agent_outbox_pages ${s.outboxPages}`]);
  if (s.outboxOldestTs != null) {
    metric('agent_outbox_oldest_timestamp_seconds', 'gauge',
      'Unix time the page waiting longest was scraped; absent when none waits.',
      [`agent_outbox_oldest_timestamp_seconds ${s.outboxOldestTs}`]);
  }
  metric('agent_crawl_running', 'gauge',
    '1 while a crawl is running.', [`agent_crawl_running ${s.running}`]);
  metric('agent_schedule_failures', 'gauge',
    'Scheduled runs that failed in a row; 0 once one works.', [`agent_schedule_failures ${s.scheduleFailures}`]);
  if (s.nextRunTs != null) {
    metric('agent_next_run_timestamp_seconds', 'gauge',
      'Unix time of the next scheduled run; in the past only while a crawl runs. Absent when the schedule is off.',
      [`agent_next_run_timestamp_seconds ${s.nextRunTs}`]);
  }
  return out.join('\n') + '\n';
}

/** Constant-time check of `Authorization: Bearer <token>`; no token configured → open. */
function authOk(header, token) {
  if (!token) return true;
  const m = String(header || '').match(/^Bearer (.+)$/);
  if (!m) return false;
  const a = createHash('sha256').update(m[1]).digest();
  const b = createHash('sha256').update(token).digest();
  return timingSafeEqual(a, b);
}

/** Port from CM_METRICS_PORT: undefined → 9464, '0'/'off' → null (disabled). */
function resolvePort(raw) {
  if (raw == null || raw === '') return 9464;
  const v = String(raw).trim().toLowerCase();
  if (v === '0' || v === 'off') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 9464;
}

/** True for hosts that only this machine can reach. */
function isLoopback(host) {
  // An IP literal only (net.isIPv4), so a hostname like "127.example" can't pass.
  return host === 'localhost' || host === '::1' || (net.isIPv4(host) && host.startsWith('127.'));
}

/**
 * Start the listener (loopback by default; a non-loopback host needs a token;
 * returns null when refused). `port: 0` binds a random port (tests). Returns the server.
 * @param {{metrics?:object, port:number, host?:string, token?:string}} opts
 */
function startServer(opts) {
  const m = opts.metrics || metrics;
  const host = opts.host || '127.0.0.1';
  if (!isLoopback(host) && !opts.token) {
    console.warn('[agent] metrics: not starting — CM_METRICS_HOST is not loopback and CM_METRICS_TOKEN is unset');
    return null;
  }
  const server = http.createServer((req, res) => {
    const path = (req.url || '').split('?')[0];
    if (req.method !== 'GET' || path !== '/metrics') { res.writeHead(404).end('not found\n'); return; }
    if (!authOk(req.headers.authorization, opts.token)) { res.writeHead(401).end('unauthorized\n'); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
    res.end(m.render());
  });
  server.on('error', (e) => console.warn('[agent] metrics server error:', e && e.message));
  server.listen(opts.port, host);
  return server;
}

const metrics = createMetrics();

module.exports = { isLoopback, createMetrics, renderMetrics, authOk, resolvePort, startServer, metrics };
