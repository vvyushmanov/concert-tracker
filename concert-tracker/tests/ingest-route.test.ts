/**
 * Integration test for what the scraper agent talks to: POST /api/ingest and GET
 * /api/ingest/status (the token, what a body may be, a batch sent twice), and the worker
 * that writes a stored page to the database, with the real ingest_json.py and with
 * INGEST_WRITER=typescript. Needs a test database (tools/test-db.sh) and a Python with scripts/requirements.txt ($PYTHON_BIN,
 * else python3):
 *   npx tsx tests/ingest-route.test.ts
 */
import './require-test-db';
import { join } from 'path';
import { prisma } from '@/lib/prisma';
import { ingestHealth } from '@/lib/ingestHealth';

const TOKEN = 'test-ingest-route-token';
process.env.INGEST_TOKEN = TOKEN;
process.env.INGEST_WORKER_ENABLED = 'false'; // a post only stores: the test drains the queue itself
process.env.SCRIPTS_DIR = join(__dirname, '../scripts'); // read when lib/runScript.ts is imported

const P = 'test-ingest-route-';
const PAGE = `${P}de-p1`;
const URL_A = `https://${P}site.example/concert_-_a-951001.html`;
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

/** A concert as the agent sends it (agent/scraper.js). */
const concert = (eventUrl: string) => ({
  event_url: eventUrl, event_name: `${P}event`, date_start: '2027-03-20', date_end: '2027-03-20', venue: 'Hall', city: `${P}city`,
  country: 'Germany', postal_code: null, performers: [`${P}artist`], image_url: null, organizer: null, organizer_url: null, ticket_links: [],
  _sourceCountry: 'de',
});

const unnamed: string[] = []; // the ids given to batches that came without one
async function cleanup() {
  await prisma.ingestBatch.deleteMany({ where: { OR: [{ batchId: { startsWith: P } }, { batchId: { in: unnamed } }] } });
  await prisma.concert.deleteMany({ where: { eventUrl: { contains: P } } }); // sources and links cascade
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
}

async function main() {
  const { POST } = await import('@/app/api/ingest/route');
  const { GET } = await import('@/app/api/ingest/status/route');
  const { drainLoop } = await import('@/app/api/ingest/worker');
  await cleanup(); // of a run that was cut off

  const auth = (token: string | null): Record<string, string> => (token === null ? {} : { authorization: `Bearer ${token}` });
  const send = async (body: string, token: string | null = TOKEN) => {
    const res = await POST(new Request('http://localhost/api/ingest', { method: 'POST', headers: auth(token), body }));
    return { status: res.status, body: await res.json() };
  };
  const post = (json: unknown) => send(JSON.stringify(json));
  const status = async (token: string | null = TOKEN) => {
    const res = await GET(new Request('http://localhost/api/ingest/status', { headers: auth(token) }));
    return { status: res.status, body: await res.json() };
  };
  const batch = (batchId: string) => prisma.ingestBatch.findUnique({ where: { batchId } });

  console.log('— the token —');
  const before = await prisma.ingestBatch.count();
  for (const [name, token] of [['no token', null], ['a wrong one', 'definitely-not-the-token'], ['a wrong one of another length', 'x']] as const) {
    check((await send('[]', token)).status === 401 && (await status(token)).status === 401, `${name}: 401`);
  }
  delete process.env.INGEST_TOKEN;
  check((await send('[]')).status === 503 && (await status()).status === 503, 'none set on the server: 503, not open to all');
  process.env.INGEST_TOKEN = TOKEN;

  console.log('— the body —');
  const refused: [string, string][] = [
    ['not JSON', 'this is not json'],
    ['no array', '{"not":"an array"}'],
    ['more concerts than a page can hold', JSON.stringify(Array(1001).fill({}))],
    ['a batchId too long for its column', JSON.stringify({ batchId: P.padEnd(256, 'x'), concerts: [] })],
  ];
  for (const [name, body] of refused) check((await send(body)).status === 400, `${name}: 400`);
  check(await prisma.ingestBatch.count() === before, 'nothing refused was stored');
  const bare = await post([]);
  unnamed.push(bare.body.batchId);
  check(bare.status === 202 && bare.body.accepted === true && bare.body.received === 0 && /^auto-/.test(bare.body.batchId),
    'a bare array is accepted and gets an id');

  console.log('— a page, sent twice —');
  const first = await post({ batchId: PAGE, source: 'de p1', concerts: [concert(URL_A)] });
  check(first.status === 202 && first.body.batchId === PAGE && first.body.received === 1 && first.body.status === 'PENDING', 'stored under its id, to be processed');
  const again = await post({ batchId: PAGE, concerts: [{ bogus: true }, {}] });
  const stored = await batch(PAGE);
  check(again.status === 202 && again.body.received === 1 && JSON.parse(stored?.payload ?? 'null')?.[0]?.event_url === URL_A,
    'the same id again changes nothing, whatever it holds');

  console.log('— at the same moment —');
  const [a, b] = await Promise.all([post({ batchId: `${P}a`, concerts: [] }), post({ batchId: `${P}b`, concerts: [] })]);
  check(a.status === 202 && b.status === 202 && !!(await batch(`${P}a`)) && !!(await batch(`${P}b`)), 'two pages: both stored');
  // Several rounds: whether the two collide is up to the timing
  const statuses: number[] = [];
  for (let i = 0; i < 3; i++) {
    const page = { batchId: `${P}twin${i}`, concerts: [] };
    statuses.push(...(await Promise.all([post(page), post(page)])).map((r) => r.status));
  }
  check(statuses.every((s) => s === 202), `one page twice: accepted both times (got ${[...new Set(statuses)].join(', ')})`);
  check(await prisma.ingestBatch.count({ where: { batchId: { startsWith: `${P}twin` } } }) === 3, 'and stored once');

  console.log('— the worker —');
  // Every batch is a Python process of a second or more: two are enough, the page and the bare array
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P, not: PAGE } } });
  const queued = await status();
  check(queued.status === 200 && ['PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'ERROR'].every((k) => typeof queued.body.counts[k] === 'number'),
    'the status counts the batches of every state');
  await drainLoop();
  // A pass with new concerts asks for their coordinates and pictures 20 s later: not from here
  const { __ingestWorker: worker } = globalThis as unknown as { __ingestWorker?: { metaTimer: NodeJS.Timeout | null } };
  if (worker?.metaTimer) clearTimeout(worker.metaTimer);
  const done = await batch(PAGE);
  check(done?.status === 'DONE' && done.payload === '' && done.finishedAt !== null, `the page is done (${done?.status}${done?.error ? `: ${done.error}` : ''})`);
  const written = await prisma.concert.findUnique({
    where: { eventUrl: URL_A }, include: { artists: { include: { artist: true } }, cityMapping: true, countryObj: true },
  });
  check(written?.artists[0]?.artist.name === `${P}artist` && written.cityMapping?.originalCity === `${P}city` && written.countryObj?.name === 'Germany',
    'its concert is in the database, with the artist and the city');
  const after = await status();
  check(after.body.inFlight === 0 && after.body.counts.DONE - queued.body.counts.DONE === queued.body.inFlight, 'the status shows the queue empty and the batches done');
  await prisma.ingestBatch.update({ where: { batchId: PAGE }, data: { listings: 1 } }); // as for a page of the source site
  const shown = await ingestHealth();
  check(shown.last?.name === 'Germany, page 1' && shown.last.status === 'DONE' && shown.last.concerts === 1 && shown.last.added === 1,
    `the admin page says what was written last (${JSON.stringify(shown.last)})`);
  check(shown.countries.some((c) => c.code === 'de' && !c.late && c.pages === 1 && c.concerts === 1), 'and that Germany was just delivered');
  await prisma.ingestBatch.update({ where: { batchId: PAGE }, data: { listings: 25 } });
  const retried = (await ingestHealth()).last;
  check(retried?.concerts === 25 && retried.added === null, 'after a retry of one of its 25 concerts it does not say that 1 was new');
  await prisma.ingestBatch.update({ where: { batchId: PAGE }, data: { listings: null, received: 0 } });
  const unnumbered = await ingestHealth();
  check(unnumbered.last?.concerts === null && unnumbered.countries.find((c) => c.code === 'de')?.concerts === 1,
    'a page without a stored number shows none, and counts for its country with what the run was given');
  await prisma.ingestBatch.update({ where: { batchId: PAGE }, data: { batchId: `${PAGE}-late` } });
  const delayed = await ingestHealth();
  check(delayed.last?.name === 'Germany, page 1' && delayed.countries.some((c) => c.code === 'de' && !c.late && c.pages === 1), 'a page delivered late is still that page of Germany');
  await prisma.ingestBatch.update({ where: { batchId: `${PAGE}-late` }, data: { batchId: PAGE } });
  const late = await post({ batchId: PAGE, concerts: [concert(URL_A)] });
  check(late.status === 202 && late.body.status === 'DONE' && (await batch(PAGE))?.status === 'DONE', 'sent once more: reported done, not processed again');

  console.log('— the same with the writer in TypeScript (#71) —');
  process.env.INGEST_WRITER = 'typescript';
  const URL_B = `https://${P}site.example/concert_-_b-951002.html`;
  await post({ batchId: `${P}de-p2`, concerts: [concert(URL_B), { ...concert(URL_B), country: 'Narnia' }] });
  await drainLoop();
  if (worker?.metaTimer) clearTimeout(worker.metaTimer);
  const second = await batch(`${P}de-p2`);
  check(second?.status === 'PARTIAL' && JSON.parse(second.payload).length === 1 && JSON.parse(second.payload)[0].country === 'Narnia' && !!second.error?.includes("unknown country 'Narnia'"),
    `what can't be written stays in the batch, with the reason (${second?.status}: ${second?.error})`);
  const [fromScript, fromApp] = await Promise.all([URL_A, URL_B].map(async (eventUrl) => {
    const { id: _1, eventUrl: _2, createdAt: _3, updatedAt: _4, ...rest } = await prisma.concert.findUniqueOrThrow({
      where: { eventUrl }, include: { artists: { select: { artistId: true, isPrimary: true } } },
    });
    return rest;
  }));
  check(JSON.stringify(fromApp) === JSON.stringify(fromScript), `the concert is stored as the script stores it (${JSON.stringify(fromApp)})`);
  const { new: added, concerts_created: created, artists_created: artists, artist_concert_links_created: links } = JSON.parse(second?.result ?? '{}');
  check(JSON.stringify([added, created, artists, links]) === '[1,1,0,1]', `and counted (${second?.result})`);
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
