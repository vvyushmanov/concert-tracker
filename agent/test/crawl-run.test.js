/*
 * Whole crawls on a fake window and a fake backend (crawlRun.js, outbox.js), and the
 * schedule on a fake clock (scheduler.js) — no Electron required.
 *   node test/crawl-run.test.js
 *
 * What they are about: every page read reaches the backend or stays queued, and a
 * failed run never stops the schedule (#66); a run crawls the countries users have
 * active (#11).
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { mock } = require('node:test');
const { createCrawlRunner, sentBatchId, LATE_MS, PUSH_PAUSE_MS } = require('../crawlRun');
const { createOutbox } = require('../outbox');
const { createScheduler, nextSlot, readLastSlot, writeLastSlot } = require('../scheduler');
const checkpoint = require('../crawlCheckpoint');
const { createMetrics } = require('../metrics');
const { crawlCountries } = require('../crawlCountries');
const { fetchUserCountries } = require('../ingestClient');
const { fakeWin } = require('./fakeWindow');

let passed = 0;
let failed = 0;
function same(got, want, msg) {
  try { assert.deepStrictEqual(got, want); passed++; console.log(`  ✅ ${msg}`); } catch {
    failed++; console.error(`  ❌ ${msg}\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
  }
}

const MIN = 60 * 1000;
const T = 1_800_000_000_000;
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-run-'));

/** The page part of a batch id: "<ms>-<random>-fr-p2" → "fr-p2" (with "-late", if it is there). */
const short = (batchId) => batchId.replace(/^\d+-\d+-/, '');

/**
 * One agent on `dir`; make another one on the same dir to restart it. `answer(name)`
 * is the backend: it throws to refuse a page. Every page takes `pageMs` of its clock.
 */
function agent(dir, { answer = () => {}, at = T, pageMs = 0 } = {}) {
  const a = { time: at, got: [], asked: [], logs: [], quitting: false, metrics: createMetrics(), answer };
  a.runner = createCrawlRunner({
    dir,
    push: async (concerts, { batchId }) => {
      a.asked.push(short(batchId));
      a.answer(short(batchId));
      a.got.push(short(batchId));
      return { accepted: true, batchId, status: 'PENDING' };
    },
    log: (m) => a.logs.push(m),
    metrics: a.metrics,
    isQuitting: () => a.quitting,
    now: () => a.time,
  });
  a.crawl = (script, countries, { resume, ...cfg } = {}) => {
    const win = fakeWin(script);
    const load = win.loadURL;
    win.loadURL = (u) => { a.time += pageMs; return load(u); };
    a.win = win;
    return a.runner.run(win, { countries, maxPages: 10, ...cfg }, { resume, loadRetryDelaysMs: [1] });
  };
  /** What is left of an interrupted crawl, if `countries` is what a new one would crawl. */
  a.resumable = (countries, maxPages = 10) => a.runner.findResumable({ maxPages }, async () => countries);
  a.waiting = () => a.runner.outbox.pages().map((e) => short(e.batchId));
  /** Where the checkpoint on disk is: "fr3", "end", or null without one. */
  a.saved = () => {
    const { cp } = checkpoint.read(dir);
    return cp && (cp.cc === null ? 'end' : `${cp.cc}${cp.nextPage}`);
  };
  return a;
}

const FR3 = { '/next_fr_p1.html': 5, '/next_fr_p2.html': 4, '/next_fr_p3.html': 3 };

async function crawls() {
  const dir = tempDir();
  const fresh = () => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir); };

  console.log('— a crawl that goes well —');
  {
    const a = agent(dir);
    const r = await a.crawl({ ...FR3, '/next_ge_p1.html': 2 }, ['fr', 'ge']);
    same(a.got, ['fr-p1', 'fr-p2', 'fr-p3', 'ge-p1'], 'every page is delivered, in order');
    same(r.result, { received: 14, batches: 4, scraped: 14, waiting: 0, crawlOutcome: 'complete' }, 'the summary counts them; the crawl is complete');
    same([r.retry, a.saved(), fs.readdirSync(path.join(dir, 'outbox'))], [null, null, []], 'nothing to continue, nothing left on disk');
  }

  console.log('— a failed push followed by successful pages —');
  {
    fresh();
    let down = true;
    const a = agent(dir, { answer: (p) => { if (p === 'fr-p2' && down) { down = false; throw httpError(500); } }, pageMs: 2 * PUSH_PAUSE_MS });
    const saved = [];
    const { put } = a.runner.outbox;
    a.runner.outbox.put = (page) => { saved.push(a.saved()); put(page); };
    const r = await a.crawl(FR3, ['fr']);
    same(a.asked, ['fr-p1', 'fr-p2', 'fr-p2', 'fr-p3'], 'the failed page goes again before the next one');
    same(saved, ['fr1', 'fr2', 'fr2'], 'the checkpoint stays at the undelivered page while the crawl goes on');
    same([r.result.crawlOutcome, r.result.received, a.waiting()], ['complete', 12, []], 'delivered in the end: a complete crawl');
    same([a.metrics.state.pagesPushed, a.metrics.state.pushFailures], [3, 1], 'metrics: 3 pages pushed, 1 failure');
  }

  console.log('— a backend that stays down, then a restart —');
  {
    fresh();
    const a = agent(dir, { answer: () => { throw new Error('ECONNREFUSED'); } });
    const r = await a.crawl(FR3, ['fr']);
    same(a.win.loads['/next_fr_p3.html'], 1, 'the crawl reads all pages all the same');
    same(a.asked, ['fr-p1', 'fr-p1'], 'one failure pauses the pushes for a minute: one more try at the end, not one per page');
    same([a.waiting(), a.saved()], [['fr-p1', 'fr-p2', 'fr-p3'], null], 'all of it waits; nothing left to crawl, so no checkpoint');
    same([r.retry, r.result.crawlOutcome, r.result.received, r.result.waiting], [null, 'partial', 0, 3], 'not a complete crawl, and none counted as received');

    const b = agent(dir, { at: T + 30 * MIN });
    same(b.waiting(), ['fr-p1', 'fr-p2', 'fr-p3'], 'a restarted agent finds the pages');
    await b.crawl({ '/next_fr_p1.html': 6 }, ['fr']);
    same(b.got, ['fr-p1', 'fr-p2', 'fr-p3', 'fr-p1'], 'the next run sends them first, then its own');
    same(b.waiting(), [], 'the outbox is empty again');
  }

  console.log('— a page delivered much later —');
  {
    fresh();
    const a = agent(dir, { answer: () => { throw new Error('ECONNREFUSED'); } });
    await a.crawl(FR3, ['fr']);
    const b = agent(dir, { at: T + LATE_MS + MIN });
    await b.runner.deliver();
    same(b.got, ['fr-p1-late', 'fr-p2-late', 'fr-p3-late'], 'goes under an id that is no page of a crawl');
    // The backend's own rule: parsePageBatchId in concert-tracker/lib/crawlCoverage.ts.
    const source = fs.readFileSync(path.join(__dirname, '../../concert-tracker/lib/crawlCoverage.ts'), 'utf8');
    const rule = /\/(\^\(\.\+\)-\S+\$)\//.exec(source);
    const re = rule && new RegExp(rule[1]);
    const page = { batchId: '1800000000000-7-fr-p2', scrapedAt: T };
    same([!!re && re.test(sentBatchId(page, T + LATE_MS)), !!re && re.test(sentBatchId(page, T + LATE_MS + 1))], [true, false], 'the backend reads the first as a page of a crawl, and not the second');
  }

  console.log('— a page the backend refuses —');
  {
    fresh();
    const a = agent(dir, { answer: (p) => { if (p === 'fr-p2') throw httpError(400); } });
    const r = await a.crawl(FR3, ['fr']);
    same([a.got, a.waiting()], [['fr-p1', 'fr-p3'], ['fr-p2']], "stays queued and doesn't hold up the others");
    same([a.asked.filter((p) => p === 'fr-p2').length, r.result.crawlOutcome], [1, 'partial'], 'is asked once per run; the crawl is not complete');
    a.answer = () => {};
    await a.crawl({}, ['fr']);
    same([a.got.includes('fr-p2'), a.waiting()], [true, []], 'the next run tries it again');
  }
  {
    fresh();
    const a = agent(dir, { answer: () => { throw httpError(401); } });
    await a.crawl(FR3, ['fr']);
    same([a.asked, a.waiting().length], [['fr-p1', 'fr-p1'], 3], 'a wrong token is about the backend, not the page: all of them wait');
  }

  console.log('— the agent dies part-way, with pages undelivered —');
  {
    fresh();
    const a = agent(dir, { answer: (p) => { if (p !== 'fr-p1') throw new Error('ECONNREFUSED'); } });
    a.runner.outbox.put = ((put) => (page) => { put(page); if (page.page === 3) a.quitting = true; })(a.runner.outbox.put);
    const r = await a.crawl({ ...FR3, '/next_fr_p4.html': 2, '/next_ge_p1.html': 2 }, ['fr', 'ge']);
    same([r.result.crawlOutcome, r.retry, a.saved(), a.waiting()], ['partial', null, 'fr2', ['fr-p2', 'fr-p3']], 'the checkpoint is at the first undelivered page');

    const b = agent(dir, { at: T + 5 * MIN });
    const resume = await b.resumable(['fr', 'ge']);
    const again = await b.crawl({ ...FR3, '/next_fr_p4.html': 2, '/next_ge_p1.html': 2 }, ['fr', 'ge'], { resume });
    same(b.got, ['fr-p2', 'fr-p3', 'fr-p4', 'ge-p1'], 'the next start sends the queued pages, then goes on after them');
    same([b.win.loads['/next_fr_p2.html'], b.win.loads['/next_fr_p3.html']], [undefined, undefined], "…and doesn't read them again");
    same([again.result.crawlOutcome, again.result.received, again.result.batches, b.saved()], ['complete', 16, 5, null], 'the run is complete and its summary covers both parts');
  }

  console.log('— a country that ends on an error —');
  {
    fresh();
    const broken = { ...FR3, '/next_ge_p1.html': 2 };
    const a = agent(dir);
    const win = fakeWin(broken);
    const js = win.webContents.executeJavaScript;
    win.webContents.executeJavaScript = async (code) => {
      if (win.webContents.getURL().endsWith('/next_fr_p2.html')) throw new Error('extractor broke');
      return js(code);
    };
    const r = await a.runner.run(win, { countries: ['fr', 'ge'], maxPages: 10 }, { loadRetryDelaysMs: [1] });
    same(a.got, ['fr-p1', 'ge-p1'], 'the other countries are still crawled');
    same([a.saved(), checkpoint.read(dir).cp.done], ['fr2', ['ge']], 'it is not finished: the checkpoint stays at its page');
    same([r.result.crawlOutcome, r.retry && r.retry.delayMs], ['partial', 10 * MIN], 'the rest of it is tried again in 10 minutes');
    same(/fr p2 .*extractor broke/.test(r.retry.reason), true, 'the reason names the page and the error');

    const again = await a.crawl(broken, ['fr', 'ge'], { resume: await a.resumable(['fr', 'ge']) });
    same([a.got, a.win.loads['/next_ge_p1.html']], [['fr-p1', 'ge-p1', 'fr-p2', 'fr-p3'], undefined], 'the retry reads only what is missing');
    same([again.result.crawlOutcome, again.retry, a.saved()], ['complete', null, null], 'then the run is complete');
  }
  {
    fresh();
    const a = agent(dir);
    const site = { ...FR3, '/next_fr_p2.html': 'http503' };
    const delays = [];
    let r = await a.crawl(site, ['fr']);
    while (r.retry && r.retry.delayMs !== null) {
      delays.push(r.retry.delayMs / MIN);
      r = await a.crawl(site, ['fr'], { resume: await a.resumable(['fr']) });
    }
    same([delays, r.retry && r.retry.delayMs, a.saved()], [[10, 20, 40], null, null], 'a page that never loads: three retries, then given up');
  }

  {
    // A crawl that gets no further: what comes after an undelivered page is done over at
    // every retry, and that must not pass for progress.
    const retries = async (site, countries, answer, maxPages = 10) => {
      fresh();
      let a = agent(dir, { answer });
      const delays = [];
      let r = await a.crawl(site, countries, { maxPages });
      while (r.retry && r.retry.delayMs !== null && delays.length < 9) {
        delays.push(r.retry.delayMs / MIN);
        if (delays.length === 2) a = agent(dir, { answer, at: a.time }); // a restart in between
        const resume = await a.resumable(countries, maxPages);
        if (!resume) { delays.push('dropped'); break; }
        r = await a.crawl(site, countries, { resume });
      }
      return [delays, r.retry && r.retry.delayMs, a.waiting()];
    };
    const down = () => { throw new Error('ECONNREFUSED'); };
    const threeThenGivenUp = (waiting) => [[10, 20, 40], null, waiting];
    same(await retries({ ...FR3, '/next_fr_p3.html': 'http503' }, ['fr'], down),
      threeThenGivenUp(['fr-p1', 'fr-p2']), 'the same with pages waiting in the outbox');
    same(await retries({ ...FR3, '/next_ge_p1.html': 'http503' }, ['fr', 'ge'], down, 3),
      threeThenGivenUp(['fr-p1', 'fr-p2', 'fr-p3']), '…with a whole country waiting');
    same(await retries({ ...FR3, '/next_ge_p1.html': 'http503' }, ['fr', 'ge'], (p) => { if (p === 'fr-p2') throw httpError(400); }),
      threeThenGivenUp(['fr-p2']), '…with a refused page, after which everything is read again');
  }
  {
    fresh();
    let starts = 0;
    for (; starts < 9; starts++) {
      const a = agent(dir, { answer: () => { throw new Error('ECONNREFUSED'); } });
      const resume = starts ? await a.resumable(['fr', 'ge'], 3) : null;
      if (starts && !resume) break;
      const crash = new Promise((r) => { a.crashed = r; });
      const win = fakeWin({ ...FR3 });
      const load = win.loadURL;
      win.loadURL = (u) => { if (u.endsWith('/next_ge_p1.html')) { a.crashed(); return new Promise(() => {}); } return load(u); };
      a.runner.run(win, { countries: ['fr', 'ge'], maxPages: 3 }, { resume, loadRetryDelaysMs: [1] });
      await crash; // the process is gone: nothing after this point runs
    }
    same(starts, 4, 'a page that crashes the agent every time, behind undelivered ones: three resumes, then given up');
  }
  {
    fresh();
    const site = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`/next_fr_p${n}.html`, n]));
    const resumedAt = [];
    for (let n = 1; n <= 6; n++) {
      const a = agent(dir, { answer: () => { throw new Error('ECONNREFUSED'); } });
      a.metrics.pagePushFailed = () => { a.quitting = true; };
      const resume = n > 1 ? await a.resumable(['fr']) : null;
      if (n > 1 && !resume) break;
      await a.crawl(site, ['fr'], { resume });
      resumedAt.push(Object.keys(a.win.loads).join());
    }
    same(resumedAt, Object.keys(site), 'the backend is down and the agent restarts after every page: each start reads the next one');
  }

  console.log('— the summary with pages that are not delivered —');
  {
    fresh();
    const a = agent(dir, { answer: () => { throw new Error('ECONNREFUSED'); } });
    const site = { ...FR3, '/next_ge_p1.html': 'http503' };
    await a.crawl(site, ['fr', 'ge']);
    const resume = await a.resumable(['ge']);
    const r = await a.crawl({ '/next_ge_p1.html': 2 }, ['ge'], { resume });
    same([r.result.received, r.result.batches, r.result.waiting], [0, 0, 4], 'a country dropped meanwhile: its waiting pages are not subtracted from the rest');
  }
  {
    fresh();
    const a = agent(dir);
    a.runner.outbox.put = ((put) => (page) => {
      put(page);
      const [name] = fs.readdirSync(path.join(dir, 'outbox'));
      if (page.page === 2) fs.writeFileSync(path.join(dir, 'outbox', name), '{half');
    })(a.runner.outbox.put);
    const r = await a.crawl(FR3, ['fr']);
    same([a.got, r.result.crawlOutcome, r.result.received, r.result.batches], [['fr-p1', 'fr-p3'], 'partial', 8, 2], 'a page whose file was damaged is not counted, and the crawl is not complete');
  }

  console.log('— "Stop this crawl" —');
  {
    fresh();
    const a = agent(dir, { answer: (p) => { if (p === 'fr-p2') { a.runner.stop(); throw new Error('ECONNREFUSED'); } } });
    const r = await a.crawl(FR3, ['fr']);
    same([r.retry, a.saved(), r.result.crawlOutcome], [null, null, 'partial'], 'is not continued');
    same(a.waiting(), ['fr-p2'], 'but a page already read still goes out later');
  }

  console.log('— outbox —');
  {
    fresh();
    const page = (n) => ({ batchId: `b${n}`, runId: 'r', cc: 'fr', page: n, total: n, scrapedAt: T + n, concerts: [{ n }] });
    const box = createOutbox(dir);
    for (let n = 1; n <= 12; n++) box.put(page(n));
    fs.writeFileSync(path.join(dir, 'outbox', '0000000003.json'), '{half');
    const logs = [];
    const again = createOutbox(dir, { log: (m) => logs.push(m) });
    same(again.pages().map((e) => e.page), [1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'a restart keeps the order and drops only an unreadable file');
    same([logs.length, again.oldest], [1, T + 1], '…and says so');
    const sent = [];
    const send = async (e, concerts) => {
      await null;
      sent.push(concerts[0].n);
      if (e.page === 12) again.put(page(13)); // read while the queue is being sent
    };
    await Promise.all([again.flush(send, () => {}), again.flush(send, () => {})]);
    same([sent, again.size], [[1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], 0], 'two flushes at once send each page once, a new one too');

    // A link to itself in the file's place: reading it fails (ELOOP), as on a disk that has trouble.
    const file = (n) => path.join(dir, 'outbox', `${String(n).padStart(10, '0')}.json`);
    const trouble = (n) => { fs.renameSync(file(n), `${file(n)}.ok`); fs.symlinkSync(file(n), file(n)); };
    const over = (n) => { fs.unlinkSync(file(n)); fs.renameSync(`${file(n)}.ok`, file(n)); };
    const names = () => fs.readdirSync(path.join(dir, 'outbox')).filter((f) => f.endsWith('.json')).length;
    const pagesSent = async (b) => { const got = []; await b.flush(async (e) => { got.push(e.page); }, () => {}); return got; };
    const bad = createOutbox(dir);
    for (let n = 1; n <= 3; n++) bad.put(page(n));
    trouble(2);
    same([await pagesSent(bad), bad.pages().map((e) => e.page)], [[1, 3], [2]], "a page the disk can't read just now stays queued, the others go");
    over(2);
    bad.retrySetAside();
    same([await pagesSent(bad), bad.size, names()], [[2], 0, 0], '…and goes at the next run');

    for (let n = 4; n <= 5; n++) bad.put(page(n));
    trouble(5);
    const started = createOutbox(dir);
    started.put(page(6));
    over(5);
    same([started.pages().map((e) => e.page), names()], [[4, 6], 3], 'the same at a start: the file is left alone, and a new page gets another one');
    started.retrySetAside();
    same(started.pages().map((e) => e.page), [4, 5, 6], '…and the next run has it, in its place');
    trouble(5);
    const third = createOutbox(dir);
    third.retrySetAside();
    same([third.pages().map((e) => e.page), names()], [[4, 6], 2], 'if it still fails then, it is given up: it must not turn up after newer crawls');

    fs.rmSync(path.join(dir, 'outbox'), { recursive: true });
    const of = (runId, cc, n) => ({ ...page(n), batchId: `${runId}-${cc}-p${n}`, runId, cc });
    const mixed = createOutbox(dir);
    for (const p of [of('old', 'fr', 1), of('old', 'ge', 1), of('new', 'fr', 1), of('new', 'fr', 2), of('new', 'fr', 3)]) mixed.put(p);
    await mixed.flush(async (e) => { if (['old-fr-p1', 'old-ge-p1', 'new-fr-p2'].includes(e.batchId)) throw httpError(400); }, () => {});
    same(mixed.pages().map((e) => e.batchId), ['old-ge-p1', 'new-fr-p2'], 'a refused page is dropped once a newer crawl of its country is delivered, not by its own crawl or by another country');

    fs.rmSync(path.join(dir, 'outbox'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'outbox'), 'in the way');
    const noDisk = createOutbox(dir);
    noDisk.put(page(1));
    const got = [];
    await noDisk.flush(async (e, concerts) => { got.push(concerts); }, () => {});
    same(got, [[{ n: 1 }]], "a disk that can't be written: the page is held in memory and still sent");
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

async function countries() {
  console.log("— which countries a run crawls —");
  const logs = [];
  const ask = (own, answer, { follow = true, fallback } = {}) => {
    logs.length = 0;
    return crawlCountries({ countries: own, followUserCountries: follow }, {
      fetchCountries: async () => { if (answer instanceof Error) throw answer; return answer; }, log: (m) => logs.push(m), fallback,
    });
  };
  same(await ask(['fr', 'de'], ['bg', 'de', 'fr']), ['fr', 'de', 'bg'], "users' countries: those on the own list first, a new one after them");
  same(await ask(['fr', 'de'], ['de']), ['de'], 'one no user has active is not crawled');
  same(/so not crawled: fr/.test(logs.join()), true, '…and the log names it');
  same(await ask(['fr', 'de'], []), ['fr', 'de'], 'no user has any: the own list');
  same(await ask(['fr', 'de'], new Error('HTTP 404')), ['fr', 'de'], 'no answer: the own list');
  same(/HTTP 404/.test(logs.join()), true, '…and the log says why');
  same(await ask([], ['bg']), ['bg'], 'an empty own list does not matter');
  same(await ask(['fr'], ['bg'], { follow: false }), ['fr'], 'switched off: always the own list');
  const down = Object.assign(new Error('fetch failed'), { temporary: true });
  same(await ask(['fr'], down, { fallback: ['fr', 'bg'] }), ['fr', 'bg'], "a crawl to be continued keeps its plan while the web app can't be reached");
  same([await ask(['fr'], new Error('HTTP 404'), { fallback: ['fr', 'de'] }), await ask(['fr'], [], { fallback: ['fr', 'de'] })], [['fr'], ['fr']], '…but goes by the own list, as it is now, when that is what decides');

  const dir = tempDir();
  {
    const a = agent(dir);
    a.answer = () => { a.quitting = true; };
    await a.crawl({ '/next_fr_p1.html': 5 }, ['fr', 'bg']);
    const b = agent(dir);
    let asked = null;
    const resume = await b.runner.findResumable({ maxPages: 10 }, async (fallback) => { asked = fallback; return ['fr', 'de']; });
    same([asked, resume.countries], [['fr', 'bg'], ['fr', 'de']], "an interrupted crawl goes on with today's countries: bg dropped, de added");
    checkpoint.clear(dir);
    asked = null;
    same([await b.runner.findResumable({ maxPages: 10 }, async () => { asked = true; return []; }), asked], [null, null], 'nothing interrupted: the web app is not asked');
  }
  {
    const a = agent(dir);
    let answer;
    const plan = a.runner.findResumable({ maxPages: 10 }, () => new Promise((r) => { answer = r; }));
    same(await plan, null, 'no checkpoint yet');
    checkpoint.write(dir, checkpoint.create({ runId: 'old', countries: ['fr'], maxPages: 10, now: T }));
    const late = a.runner.findResumable({ maxPages: 10 }, () => new Promise((r) => { answer = r; }));
    const crawl = a.crawl({ '/next_ge_p1.html': 2 }, ['ge']);
    answer(['fr']);
    same([await late, (await crawl).result.crawlOutcome], [null, 'complete'], 'a crawl that started while the web app was asked is left alone');
    const during = a.crawl({ '/next_ge_p1.html': 2 }, ['ge']);
    let asked = null;
    same([await a.runner.findResumable({ maxPages: 10 }, async () => { asked = true; return ['fr']; }), asked], [null, null], '…and one already running: nothing is asked');
    same((await during).result.crawlOutcome, 'complete', '…and it finishes');
  }
  {
    // Each answer comes only after something else has happened.
    const lateAnswer = async (countries, meanwhile) => {
      checkpoint.write(dir, checkpoint.create({ runId: 'old', countries: ['fr'], maxPages: 10, now: T }));
      const a = agent(dir);
      let answer;
      const late = a.runner.findResumable({ maxPages: 10 }, () => new Promise((r) => { answer = r; }));
      meanwhile(a);
      answer(countries);
      const resume = await late;
      return [resume && resume.countries, a.saved()];
    };
    same(await lateAnswer(['fr'], () => {}), [['fr'], 'fr1'], 'a late answer: the crawl goes on');
    same(await lateAnswer(['fr'], (a) => { a.quitting = true; }), [null, 'fr1'], '…not if the app quits meanwhile');
    same(await lateAnswer([], (a) => { a.quitting = true; }), [null, 'fr1'], '…and the checkpoint stays for the next start, whatever the answer');
    same(await lateAnswer(['fr'], (a) => a.runner.stop()), [null, null], '…nor if it was stopped meanwhile');
    checkpoint.clear(dir);
  }
  {
    const a = agent(dir);
    let answer;
    const wait = () => new Promise((r) => { answer = r; });
    const first = a.runner.askCountries(wait);
    a.runner.stop();
    answer(['fr']);
    same(await first, null, '"Stop this crawl" while the web app is asked: the crawl does not start');
    const second = a.runner.askCountries(wait);
    answer(['fr']);
    same(await second, ['fr'], '…and the next one does');
    const third = a.runner.askCountries(wait);
    a.quitting = true;
    answer(['fr']);
    same(await third, null, 'the same for a quit');
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

async function asking() {
  console.log('— asking the web app —');
  const seen = [];
  let replies = [];
  const srv = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    const [status, body, headers = {}] = replies.length > 1 ? replies.shift() : replies[0];
    res.writeHead(status, { Connection: 'close', ...headers }); res.end(body);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/api/ingest`;
  const get = async (...r) => {
    seen.length = 0; replies = r;
    try { return await fetchUserCountries({ url: base, token: 't' }); } catch (e) { return e.temporary ? `${e.message}, for now` : e.message; }
  };
  try {
    same(await get([200, '{"countries":["FR","ge","fr","xk1",""]}']), ['fr', 'ge'], 'two-letter codes, lower case, each once');
    same(seen, ['GET /api/ingest/countries Bearer t'], 'from the route next to the ingest one, with the same token');
    same([await get([404, 'Not found']), seen.length], ['HTTP 404', 1], 'a web app without the route: an error, at once');
    same([await get([503, ''], [200, '{"countries":["fr"]}']), seen.length], [['fr'], 2], 'a server error is tried again');
    same([await get([502, '']), seen.length], ['HTTP 502, for now', 3], 'three times at most');
    const notAList = 'the reply is not a list of countries';
    same([await get([200, '<html>sign in</html>']), await get([200, 'null']), await get([200, '{"countries":[1]}'])], [notAList, notAList, notAList], 'a sign-in page or another shape: an error');
    same(await get([200, '{"countries":[]}']), [], 'nobody has any: an empty list, not an error');
  } finally { srv.close(); }
}

async function schedules() {
  const at = (h, m = 0, day = 4) => new Date(2026, 5, day, h, m).getTime();
  const twice = { runsPerDay: 2, anchorHour: 9, jitterMinutes: 90 };
  const clock = (ms) => { const d = new Date(ms); return `${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };

  console.log('— which slot is next —');
  same(clock(nextSlot(at(8), null, twice)), '4 9:00', 'no slot has run yet: the first one from now');
  same(clock(nextSlot(at(8, 20), at(9), twice)), '4 21:00', 'the 9:00 run came early (8:20): not 9:00 again');
  same(clock(nextSlot(at(9, 40), at(21, 0, 3), twice)), '4 9:00', 'restarted at 9:40, before the late 9:00 run: still 9:00');
  same(clock(nextSlot(at(12), at(21, 0, 3), twice)), '4 21:00', 'started at 12:00: a slot missed by hours is not made up for');
  same(clock(nextSlot(at(8), at(9, 0, 20), twice)), '4 9:00', 'a slot far in the future (the clock was set back) is ignored');
  same(clock(nextSlot(at(18), null, { runsPerDay: 3, anchorHour: 9 })), '5 1:00', 'three runs a day: 17:00, then 1:00 at night');

  const dir = tempDir();
  same(readLastSlot(dir), null, 'no file: no last slot');
  writeLastSlot(dir, at(9));
  same(readLastSlot(dir), at(9), 'the last slot is kept on disk');
  fs.writeFileSync(path.join(dir, 'schedule.json'), '{half');
  same(readLastSlot(dir), null, 'a broken file reads as none');
  fs.rmSync(dir, { recursive: true, force: true });

  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at(8) });
  const settle = () => new Promise((r) => setImmediate(r)).then(() => new Promise((r) => setImmediate(r)));
  const pass = async (minutes) => { for (let i = 0; i < minutes; i++) { mock.timers.tick(MIN); await settle(); } };
  try {
    console.log('— a scheduled run that fails —');
    {
      const runs = [];
      const failures = [];
      let fails = 2;
      const metrics = createMetrics();
      const s = createScheduler({
        ...twice, jitterMinutes: 0, log: () => {},
        runJob: async () => { runs.push(clock(Date.now())); if (fails-- > 0) throw new Error('window gone'); return 'ok'; },
        onFailure: (e) => { failures.push(e.message); throw new Error('an observer that breaks'); },
        onChange: () => metrics.schedule(s.failures, s.nextRunTime),
      });
      s.start();
      await pass(61);
      same([runs, failures, s.isRunning()], [['4 9:00'], ['window gone'], false], 'it is reported');
      same([clock(s.nextRunTime), s.failures, s.lastFailure.message], ['4 21:00', 1, 'window gone'], 'and the next run is armed');
      same([metrics.state.scheduleFailures, metrics.state.nextRunTs], [1, at(21) / 1000], 'the metrics show both');
      await pass(12 * 60);
      same([s.failures, clock(s.nextRunTime)], [2, '5 9:00'], 'a second failure: counted, the schedule goes on');
      await pass(12 * 60);
      same([runs, s.failures, s.lastFailure, metrics.state.scheduleFailures], [['4 9:00', '4 21:00', '5 9:00'], 0, null, 0], 'a run that works clears it');
      s.stop();
    }

    console.log('— jitter —');
    {
      mock.timers.setTime(at(6));
      const runs = [];
      const slots = [];
      const make = (random, lastSlot = null) => createScheduler({
        ...twice, lastSlot, log: () => {}, randomFn: () => random,
        runJob: async () => { runs.push(clock(Date.now())); }, onSlot: (x) => slots.push(x),
      });
      let s = make(0); // always 90 minutes early
      s.start();
      await pass(5 * 60);
      same([runs, slots.map(clock)], [['4 7:30'], ['4 9:00']], 'a run 90 minutes early uses up its slot');
      s.stop();
      s = make(0, slots[0]); // restarted at 11:00… and once more at once
      s.start();
      await pass(60);
      same([runs.length, clock(s.nextRunTime)], [1, '4 19:30'], 'also after a restart');
      s.stop();

      mock.timers.setTime(at(20));
      s = make(1, at(9)); // always 90 minutes late
      s.start();
      await pass(80); // 21:20: waiting out the jitter
      s.stop();
      runs.length = 0;
      s = make(0.5, at(9)); // the agent restarts
      s.start();
      await pass(2);
      same([runs.length, clock(s.nextRunTime)], [1, '5 9:00'], 'a restart while a late run waits does not lose it, nor run it twice');
      s.stop();
    }

    console.log('— the schedule changes during a run —');
    {
      mock.timers.setTime(at(8));
      let finish;
      const s = createScheduler({ ...twice, jitterMinutes: 0, log: () => {}, runJob: () => new Promise((r) => { finish = r; }) });
      s.start();
      await pass(61);
      s.stop();
      finish();
      await settle();
      same([s.nextRunTime, s.isRunning()], [null, false], 'switched off: the end of the run does not switch it on again');
      s.start({ runsPerDay: 1, anchorHour: 15, jitterMinutes: 0 });
      same(clock(s.nextRunTime), '4 15:00', 'a new cadence applies at once');
      s.stop();
    }
  } finally {
    mock.timers.reset();
  }
}

(async () => {
  // The crawl waits seconds between pages; run every timer at once instead.
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn) => setImmediate(fn);
  try { await crawls(); await countries(); } finally { global.setTimeout = realSetTimeout; }
  await asking();
  await schedules();
  console.log(`\nTotal: ${passed + failed}, Passed: ${passed}, Failed: ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})();
