/**
 * Integration test for lib/metadataJobs.ts: when the metadata job runs, one after another, what an
 * admin sees of it, and what the ingest worker does when it didn't do its work. What a run does:
 * metadata-ids.test.ts and metadata-images.test.ts. The providers are tests/fake-provider.ts, a
 * shell script plays refresh_playcounts.py. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/metadata-jobs.test.ts
 */
import './require-test-db';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { prisma } from '@/lib/prisma';
import { FakeProvider, type Answer } from './fake-provider';

const dir = mkdtempSync(join(tmpdir(), 'metadata-jobs-test-'));
process.env.PYTHON_BIN = '/bin/sh'; // both are read when lib/runScript.ts is imported
process.env.SCRIPTS_DIR = dir;

const P = '__test_mdjobs_';
const now = Math.floor(Date.now() / 1000);
const stamp = { createdAt: 1, updatedAt: 1 };
let passed = 0;
let bad = 0;
const real = { log: console.log, error: console.error };
Object.assign(console, { log: () => {}, warn: () => {}, error: () => {} });
const title = (t: string) => real.log(`— ${t} —`);
const check = (ok: boolean, m: string) => { ok ? passed++ : bad++; real.log(`  ${ok ? '✅' : '❌'} ${m}`); };
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  check(g === w, g === w ? m : `${m}\n       got  ${g}\n       want ${w}`);
};

const later = globalThis.setTimeout;
/** Until it holds, at most 5 s. */
async function until(what: () => Promise<boolean> | boolean) {
  for (let i = 0; i < 500; i++) {
    if (await what()) return;
    await new Promise((r) => later(r, 10));
  }
  throw new Error(`waited in vain for ${what}`);
}

const http = new FakeProvider();
const DOWN: Answer = { status: 500, text: '' };
/** MusicBrainz knows nobody. It answers a search for one of `held` once that artist is let go. */
let held = new Map<string, Promise<void>>();
const letGo: Record<string, () => void> = {};
const hold = (name: string) => held.set(name, new Promise((resolve) => { letGo[name] = resolve; }));
const searched: string[] = [];
let answer: Answer = { json: { artists: [] } };
http.answer = async ({ hostname, pathname, searchParams }) => {
  if (hostname !== 'musicbrainz.org' || pathname !== '/ws/2/artist') return DOWN;
  const name = searchParams.get('query')!.slice('artist:"'.length, -1).replace(P, '');
  searched.push(name);
  await held.get(name);
  return answer;
};

const artist = (name: string) => prisma.artist.create({ data: { name: P + name, ...stamp }, select: { id: true } }).then(({ id }) => id);
const user = async (name: string, follows: number[]) => {
  const { id } = await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', ...stamp } });
  await prisma.userArtist.createMany({ data: follows.map((artistId) => ({ userId: id, artistId, ...stamp })) });
  return id;
};
const rows = async () => (await prisma.jobRun.findMany({ where: { job: 'metadata' }, orderBy: { id: 'asc' } })).map(({ scope, startedBy, outcome }) => `${scope ?? 'all'} ${startedBy} ${outcome}`);
const ended = (n: number) => until(async () => { const all = await rows(); return all.length === n && all.every((r) => !r.endsWith('RUNNING')); });

async function clear() {
  held = new Map();
  searched.length = 0;
  await prisma.jobRun.deleteMany({ where: { job: 'metadata' } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.providerCooldown.deleteMany({});
}

async function main() {
  const { enrichAllArtists, enrichArtistMetadata, enrichUserMetadata, metadataRefreshState, refreshAllMetadata, refreshPlaycounts } = await import('@/lib/metadataJobs');
  const { jobHealth } = await import('@/lib/jobHealth');
  const { startMetadata } = await import('@/app/api/ingest/worker');
  await clear();
  eq(await prisma.artist.count(), 0, 'the test database has no other artists');

  title('the button of an admin');
  await artist('one');
  await artist('two');
  hold('two');
  const idle = await metadataRefreshState();
  eq([idle.running, idle.last, idle.paused], [null, null, []], 'nothing has run yet');
  const pause = (provider: string, nextAttemptAt: number) => ({ provider, nextAttemptAt, reason: 'x', updatedAt: now });
  await prisma.providerCooldown.createMany({ data: [pause('spotify', now + 9000), pause('fanart', now - 5), pause('ignav', now + 9000)] });
  eq((await metadataRefreshState()).paused, [{ name: 'Spotify', until: now + 9000, reason: 'x' }], 'who is paused: not one whose pause is over, nor one of another job');
  await prisma.providerCooldown.deleteMany({});
  const pressed = [refreshAllMetadata(), refreshAllMetadata()];
  await new Promise((r) => later(r, 0)); // the answer to the button is on its way
  const atOnce = (await metadataRefreshState()).running;
  await until(() => searched.includes('two'));
  const during = await metadataRefreshState();
  eq([pressed, atOnce !== null, await rows()], [[true, false], true, ['all user RUNNING']], 'pressed twice it is started once, and is there at once');
  const { since, ...at } = during.running!.progress!;
  eq([during.running!.all, during.running!.startedBy, during.last, at], [true, 'user', null, { step: 'mbids', n: 1, steps: 4, done: 1, of: 2, found: 0 }], 'how far it is');
  check(since >= now && Math.abs(during.running!.stopsAt! - during.now - 3 * 3600) < 10, 'and when it will be stopped');
  // Of the process before a restart
  const dead = await prisma.jobRun.create({ data: { job: 'metadata', startedAt: now - 3600, outcome: 'RUNNING', startedBy: 'schedule' } });
  const page = (await jobHealth()).find((j) => j.job === 'metadata' && !j.limited)!.running;
  eq([page?.here, page?.progress?.done], [true, 1], 'the Deliveries page knows it, too, and not the dead one instead');
  await prisma.jobRun.delete({ where: { id: dead.id } });
  letGo.two();
  await until(async () => (await metadataRefreshState()).running === null); // a moment after its row says so
  const after = await metadataRefreshState();
  eq([after.running, after.last?.outcome, after.last?.summary], [null, 'DONE', '0 MBID(s) found, 2 artist(s) not on MusicBrainz, 0 image(s) found, 0 without one'], 'then it is the last one');
  await prisma.jobRun.create({ data: { job: 'metadata', startedAt: now + 30, outcome: 'RUNNING', startedBy: 'schedule' } });
  const gone = await metadataRefreshState();
  eq([gone.running, gone.last?.outcome, gone.last?.finishedAt], [null, 'INTERRUPTED', null], 'one of a process that is gone was interrupted');
  eq((await jobHealth()).find((j) => j.job === 'metadata' && !j.limited)!.running?.here, false, 'also on the Deliveries page');

  title('one after another');
  await clear();
  const [slow, hers, his, both] = [await artist('slow'), await artist('hers'), await artist('his'), await artist('both')];
  const [ann, bob] = [await user('ann', [hers, both]), await user('bob', [his, both])];
  await prisma.artist.updateMany({ where: { id: { in: [hers, his, both] } }, data: { mbidCheckedAt: now } });
  hold('slow');
  void enrichAllArtists('schedule');
  await until(() => searched.includes('slow'));
  await prisma.artist.updateMany({ where: { id: { in: [hers, his, both] } }, data: { mbidCheckedAt: null } });
  enrichUserMetadata(ann);
  enrichUserMetadata(ann);
  enrichUserMetadata(bob);
  const again = enrichAllArtists('schedule');
  eq([enrichAllArtists('user') === again, refreshAllMetadata()], [true, false], 'one of all artists that waits already is enough');
  const followed = await artist('followed');
  enrichArtistMetadata(followed);
  await until(async () => (await rows()).includes(`artist-${followed} user DONE`));
  eq([searched, await rows()], [['slow', 'followed'], ['all schedule RUNNING', `artist-${followed} user DONE`]], 'one artist that somebody has just followed is not kept waiting, the others are');
  letGo.slow();
  await ended(5);
  eq((await rows()).slice(2), [`u${ann} user DONE`, `u${bob} user DONE`, 'all schedule DONE'], 'then they take their turns, two for the same user as one');
  eq(searched.slice(2), ['hers', 'both', 'his'], 'each for the artists of that user, and nobody is asked about twice');

  title('play counts');
  await clear();
  const cat = await user('cat', [await artist('heard')]);
  writeFileSync(join(dir, 'refresh_playcounts.py'), `echo "JOB_RESULT {\\"summary\\": \\"$*\\"}"\n`);
  await refreshPlaycounts(cat);
  await ended(2);
  eq([await rows(), searched], [[`u${cat}-playcounts user DONE`, `u${cat} user DONE`], ['heard']], 'first the numbers from Last.fm, then what the artists lack');
  eq((await prisma.jobRun.findFirst({ where: { scope: `u${cat}-playcounts` } }))?.summary, `--user-id ${cat} --no-color-log`, 'of that user');

  title('after a crawl');
  await clear();
  const retries: (() => void)[] = [];
  globalThis.setTimeout = ((then: () => void, ms: number, ...rest: unknown[]) =>
    (ms === 30 * 60_000 ? (retries.push(then), { unref() {} }) : later(then, ms, ...rest))) as typeof setTimeout;
  /** Start one and wait until it is written down → the retry it asked for. */
  const ends = async (start: () => void): Promise<(() => void) | undefined> => {
    const before = (await rows()).length;
    retries.length = 0;
    start();
    await ended(before + 1);
    await new Promise((r) => later(r, 20));
    if (retries.length > 1) check(false, `${retries.length} retries at once`);
    return retries[0];
  };
  try {
    await artist('due');
    const good = answer;
    answer = DOWN;
    const retry = await ends(startMetadata);
    answer = good;
    check(retry !== undefined && (await ends(retry)) === undefined, 'one that failed is run again in half an hour; that one does its work');
    eq(await rows(), ['all schedule PARTIAL', 'all schedule DONE'], 'both are noted');

    await artist('never');
    answer = DOWN;
    let next: (() => void) | undefined = startMetadata;
    let tries = -1;
    for (; next && tries < 10; tries++) next = await ends(next);
    eq(tries, 4, 'one that fails every time: four more, then it waits for the next crawl');
  } finally {
    globalThis.setTimeout = later;
  }
}

const alive = setInterval(() => {}, 1000);
main()
  .catch((e) => { bad++; real.error(e); })
  .finally(async () => {
    await clear();
    await prisma.$disconnect();
    rmSync(dir, { recursive: true });
    clearInterval(alive);
    real.log(`\n${passed} passed, ${bad} failed`);
    process.exit(bad ? 1 : 0);
  });
