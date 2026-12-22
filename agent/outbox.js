/*
 * outbox.js — scraped pages the backend hasn't acknowledged yet, on disk (#66).
 *
 * One file per page in userData/outbox/, named by its place in the queue. A page
 * is written before the first attempt to push it and deleted once the backend has
 * acknowledged it, so a page is lost neither to a backend that is down nor to an
 * agent that dies. There is no age or size limit: a crawl is a few MB.
 *
 * Pages leave strictly in the order they were scraped. The backend dates a page by
 * its arrival (IngestBatch.createdAt), so a page that overtook an older one would
 * have its facts overwritten by it, and the older one could make concerts look
 * missing or listed again (concert-tracker/lib/delisted.ts).
 *
 * The one exception is a page that is set aside: one the backend refuses for what is
 * in it (400, 413), or one the disk can't read just now. It stays queued and is tried
 * again at the next run, but doesn't hold up the rest.
 *
 * A page is only given up when its file is gone or damaged.
 */
const fs = require('fs');
const path = require('path');
const { atomicWrite } = require('./atomicWrite');

const DIR_NAME = 'outbox';

/** The backend's answer is about this page, not about the backend or the token. */
const isRefusal = (err) => !!err && (err.status === 400 || err.status === 413);

/** The disk's answer, not the file's content: the page may well be readable later. */
const isReadError = (err) => !!err.code && err.code !== 'ENOENT';

/**
 * @param {string} userData
 * @param {{log?:(m:string)=>void}} opts
 */
function createOutbox(userData, { log = () => {} } = {}) {
  const dir = path.join(userData, DIR_NAME);
  const fileOf = (e) => path.join(dir, `${String(e.seq).padStart(10, '0')}.json`);

  // Oldest first. Everything about a page except its concerts, which stay on disk.
  const entries = [];
  let lastSeq = 0;
  let flushing = null;

  function readPage(e) {
    if (e.concerts) return e.concerts; // couldn't be written: held in memory
    return JSON.parse(fs.readFileSync(fileOf(e), 'utf8')).concerts;
  }

  function drop(e) {
    const i = entries.findIndex((x) => x.seq === e.seq);
    if (i >= 0) entries.splice(i, 1);
    // A file that can't be deleted is only sent again after a restart: a no-op for the backend.
    try { fs.rmSync(fileOf(e), { force: true }); } catch (err) { log(`outbox: couldn't delete ${e.batchId} (${err.message})`); }
  }

  function load() {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir).sort()) {
      const m = /^(\d{10})\.json$/.exec(name);
      if (!m) continue;
      const e = { seq: Number(m[1]) };
      lastSeq = Math.max(lastSeq, e.seq); // of every file, so that none is overwritten
      try {
        const { concerts, ...page } = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (!page.batchId || !Array.isArray(concerts)) throw new Error('not a page');
        entries.push({ ...page, ...e });
      } catch (err) {
        if (isReadError(err)) { log(`outbox: couldn't read ${name} (${err.message}), it is tried again at the next start`); continue; }
        // The checkpoint never moved past it, so an interrupted crawl reads the page again.
        log(`outbox: dropped unreadable ${name} (${err.message})`);
        fs.rmSync(path.join(dir, name), { force: true });
      }
    }
  }
  try { load(); } catch (e) { log(`outbox: can't read ${dir}: ${e.message}`); }

  /** Queue a page: {batchId, runId, cc, page, total, scrapedAt, concerts}. Never throws. */
  function put(page) {
    const { concerts, ...rest } = page;
    const known = entries.find((e) => e.batchId === page.batchId);
    const e = { ...rest, count: concerts.length, seq: known ? known.seq : ++lastSeq };
    try {
      atomicWrite(fileOf(e), JSON.stringify({ ...rest, count: e.count, concerts }));
    } catch (err) {
      log(`outbox: couldn't write ${page.batchId} to disk (${err.message}), keeping it in memory`);
      e.concerts = concerts;
    }
    if (known) entries[entries.indexOf(known)] = e;
    else entries.push(e);
  }

  async function drain(send, onDelivered) {
    await null; // `flushing` must be set before the `finally` below clears it
    try {
      for (;;) {
        const e = entries.find((x) => !x.setAside);
        if (!e) return null;
        let concerts;
        try { concerts = readPage(e); } catch (err) {
          if (isReadError(err)) {
            e.setAside = true;
            log(`outbox: couldn't read ${e.batchId} (${err.message}), it is tried again at the next run`);
            continue;
          }
          log(`outbox: dropped unreadable ${e.batchId} (${err.message})`);
          drop(e);
          continue;
        }
        let reply;
        try { reply = await send(e, concerts); } catch (err) {
          if (!isRefusal(err)) return err;
          e.setAside = true;
          log(`outbox: the backend refused ${e.batchId} (${err.message}), it is tried again at the next run`);
          continue;
        }
        drop(e);
        onDelivered(e, reply);
      }
    } finally {
      flushing = null; // in the same step as the last look at the queue: no page can slip in between
    }
  }

  return {
    put,
    /**
     * Send the queue, oldest page first, until it is empty or a page can't be sent.
     * Resolves with the error that stopped it, or null. A second call while one is
     * running joins it.
     * @param {(page:object, concerts:object[])=>Promise<object>} send
     * @param {(page:object, reply:object)=>void} onDelivered
     */
    flush(send, onDelivered) {
      if (!flushing) flushing = drain(send, onDelivered);
      return flushing;
    },
    /** Give the pages set aside another chance (a new run: the backend may have been updated). */
    retrySetAside() { for (const e of entries) e.setAside = false; },
    has(batchId) { return entries.some((e) => e.batchId === batchId); },
    /** The queued pages, oldest first, without their concerts. */
    pages() { return [...entries]; },
    get size() { return entries.length; },
    get oldest() { return entries.length ? entries[0].scrapedAt : null; },
  };
}

module.exports = { DIR_NAME, createOutbox };
