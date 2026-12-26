/**
 * Integration test for the search that somebody waits for (#350, lib/concertSearch/soon.ts): whom it asks about right after
 * a follow or for a new country, what one user may bring, that nothing is asked twice, that nobody gets a message about
 * it, and what the pages say meanwhile. The engine and the pages are made up. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/search-at-once.test.ts
 */
import './require-test-db';
import { spentSince } from '@/lib/concertSearch/budget';
import { lookingFor, searchAtOnce, searchSoon } from '@/lib/concertSearch/soon';
import { getRelevantConcerts } from '@/lib/concerts';
import { getNews } from '@/lib/news';
import { prisma } from '@/lib/prisma';
import { clock } from '@/lib/providers/clock';
import { answers, at, calledThere, claims, concerts, crawl, DAY, drain, engine, finish, later, mode, musicbrainz, open, ours, P, plays, PRICE, quietly, same, search, section, short, site, START, tour, user } from './search-world';

const now = (more: Partial<Parameters<typeof searchAtOnce>[0]> = {}, woken?: () => Promise<void>) => quietly(() => searchAtOnce({ engine, tag: '[t]', open, ...more }, woken));
const minutes = (n: number) => { musicbrainz.now += n * 60_000; };
const asked = () => engine.asked.map((a) => a.artist);
const until = async (isSo: () => boolean | Promise<boolean>) => { for (let i = 0; i < 500 && !(await isSo()); i++) await new Promise((r) => setTimeout(r, 10)); };

async function begin(title: string, how = 'store', settings: Record<string, string> = {}) {
  await section(title, how);
  await mode(how, settings);
  musicbrainz.answer = () => ({ json: { artists: [] } }); // it doesn't know them
}
/** Somebody who has been here for long follows these now. */
async function follow(userId: number, bands: string[], more: { since?: number; favorite?: boolean } = {}) {
  const { since = at(), favorite = false } = more;
  for (const band of bands) {
    const artist = await prisma.artist.upsert({ where: { name: P + band }, update: {}, create: { name: P + band, createdAt: since, updatedAt: since } });
    await prisma.userArtist.create({ data: { userId, artistId: artist.id, favorite, createdAt: since, updatedAt: since } });
  }
}
async function country(userId: number, code: string, name: string) {
  const { id } = await prisma.country.upsert({ where: { code }, update: {}, create: { code, name: P + name, createdAt: 0, updatedAt: 0 } });
  await prisma.userActiveCountry.create({ data: { userId, countryId: id, createdAt: at() } });
}
/** What the pages say: whom it is looking for, who comes later. */
async function says(userId: number) {
  const said = await lookingFor(userId);
  return said && [said.looking.map((a) => short(a.name)).join(' '), said.later.map((a) => short(a.name)).join(' ')];
}
/** With the ingest worker on, as in production. It takes no batch here: that is what drain() is for. */
async function withWorker<T>(work: () => Promise<T>): Promise<T> {
  process.env.INGEST_WORKER_ENABLED = 'true';
  try { return await work(); } finally { process.env.INGEST_WORKER_ENABLED = 'false'; }
}
/** The writer goes by the real clock. */
async function storedNow() {
  const ids = (await prisma.concert.findMany({ where: ours, select: { id: true } })).map((c) => c.id);
  await prisma.concert.updateMany({ where: ours, data: { createdAt: at() } });
  await prisma.artistConcert.updateMany({ where: { concertId: { in: ids } }, data: { createdAt: at() } });
}
const bands = (count: number, name = 'Band') => Array.from({ length: count }, (_, i) => `${name}${String(i + 1).padStart(2, '0')}`);

async function followed() {
  await begin('a new follow');
  const old = await user('old', []);
  const fan = await user('fan', []);
  plays('Rust', ['2027-05-01', 'Bonn']);
  await follow(old, ['Rust']);
  await now();
  await drain(); // the search has stored something before: that is where news begins
  later(2);

  plays('Vale', ['2027-04-10', 'Berlin'], ['2027-04-12', 'Hamburg']);
  engine.says.set('Mire', []);
  await follow(old, ['Vale'], { since: at() - 30 * DAY });
  await follow(fan, ['Vale', 'Mire']);
  engine.asked.length = 0;
  same(await withWorker(() => says(fan)), ['Vale Mire', ''], 'the page says so before the first question');
  const report = await now();
  same([report.asked, report.answered, report.handed, asked().sort()], [2, 2, 2, ['Mire', 'Vale']], 'both are asked about, and what is seen is handed on at once');
  minutes(40);
  same(await withWorker(() => says(fan)), ['Vale', ''], 'the page waits until it is stored, however long the writer has something else to do');
  const batches = await prisma.searchClaim.findMany({ where: { batchId: { not: null }, answer: { name: `${P}Vale` } }, select: { id: true, batchId: true } });
  const theirs = { id: { in: batches.map((c) => c.id) } };
  await prisma.searchClaim.updateMany({ where: theirs, data: { batchId: null } });
  const before = await withWorker(() => says(fan));
  await prisma.searchClaim.updateMany({ where: theirs, data: { judged: 'wrong' } });
  same([before, await withWorker(() => says(fan))], [['Vale', ''], ['', '']], 'but not for what an admin has called wrong: nobody stores that');
  await prisma.searchClaim.updateMany({ where: theirs, data: { judged: null, batchId: batches[0].batchId } });
  await drain();
  same([await concerts(), await withWorker(() => says(fan))], [['04-10 Berlin Hall: web', '04-12 Hamburg Hall: web', '05-01 Bonn Hall: web'], ['', '']], 'then it is there');
  await storedNow();
  const news = async (id: number) => (await getNews(id, (await getRelevantConcerts(id)).concerts, at() - 3600)).size;
  same([await news(old), await news(fan)], [2, 0], 'its two concerts are no news for whoever has just followed them, but for whoever has waited');
  same((await answers()).map((a) => [short(a.name), a.atOnce, a.userId === fan, a.why].join(' ')).slice(1).sort(), ['Mire true true followed', 'Vale true true followed'], 'its row says for whom');

  engine.asked.length = 0;
  const second = await user('second', []);
  await follow(second, ['Vale']);
  same([(await now()).asked, await withWorker(() => says(second)), await news(second)], [0, ['', ''], 0], 'the next one who follows them finds the concerts, and nobody is asked again');

  later(35);
  await mode('store', { CONCERT_SEARCH_AT_ONCE: '0' });
  await prisma.artistSearch.updateMany({ data: { nextAt: at() + DAY } });
  const third = await user('third', []);
  await follow(third, ['Vale']);
  same(await withWorker(() => says(third)), ['', 'Vale'], 'after five weeks an answer is old: whoever may not have a new one at once reads that it comes later');

  await begin('two at the same moment');
  plays('Vale', ['2027-04-10', 'Berlin']);
  for (const name of ['a', 'b', 'c']) await follow(await user(name, []), ['Vale']);
  engine.says.set('Vale', [['2027-04-10', 'Berlin']]);
  await Promise.all([now(), now(), now()]);
  same([asked(), (await answers()).length], [['Vale'], 1], 'three processes, three users, one question');

  await begin('while a question is under way');
  const user1 = await user('one', []);
  await follow(user1, ['Vale']);
  engine.says.set('Vale', async () => {
    same(await withWorker(() => says(user1)), ['Vale', ''], 'the page says that it is looking');
    const [other, daily] = [await now(), await search({ mayStore: false })];
    same([other.asked, daily.asked], [0, 0], 'and neither another process nor the daily run asks as well');
    throw new Error('made up');
  });
  await now();
  same(asked(), ['Vale'], 'one question');
}

async function many() {
  await begin('many at once', 'store', { CONCERT_SEARCH_AT_ONCE: '3', CONCERT_SEARCH_AT_ONCE_NEW_USER: '7' });
  const old = await user('old', []);
  await follow(old, bands(12, 'Old'));
  await follow(old, ['Best'], { favorite: true });
  const fresh = await user('fresh', bands(12, 'New'), at());
  same(await withWorker(async () => [await lookingFor(old), await lookingFor(fresh)].map((l) => [l!.looking.length, l!.later.length])), [[3, 10], [7, 5]], 'the page says how many are looked for now, and how many later');
  engine.together = 5;
  const report = await now();
  same([report.asked, asked().filter((a) => a.startsWith('New')).length, asked().includes('Best')], [10, 7, true], 'each user as many as they may bring, a new one more, favorites first');
  same([engine.most, new Set(asked().slice(0, 4).map((a) => a.startsWith('New'))).size], [5, 2], 'five side by side, and nobody waits for the other one’s list');
  same((await now()).asked, 0, 'and no more after that');
  await prisma.user.update({ where: { id: fresh }, data: { username: `${P}gone` } });
  minutes(23 * 60);
  same((await now()).asked, 0, 'also a day later: then it is for the daily run');
  same((await search({ mayStore: false })).asked, 15, 'which has the rest');

  await begin('the month', 'store', { CONCERT_SEARCH_MONTH_USD: '0.4', CONCERT_SEARCH_PER_DAY: '2' });
  const list = await user('list', bands(30), at());
  const { sleep } = clock;
  clock.sleep = async (...args) => { await sleep(...args); await new Promise((r) => setTimeout(r, 20)); }; // or a quarter of an hour is over before an answer comes
  await now();
  clock.sleep = sleep;
  const spent = await spentSince(0);
  same([spent <= 280_000, spent > 280_000 - PRICE], [true, true], 'questions at once stop at 70% of the month');
  same([(await now()).asked, await withWorker(() => lookingFor(list).then((l) => l!.looking.length))], [0, 0], 'and the page promises nothing it can’t do');
  same((await search({ mayStore: false })).asked, 2, 'the rest is for the daily run, and its day is not used up by them');
  await mode('store', { CONCERT_SEARCH_MONTH_USD: '0.1' });
  same((await withWorker(() => lookingFor(list)))!.until, Date.UTC(2027, 1, 1) / 1000, 'with nothing left it says when it goes on');
  await prisma.user.delete({ where: { id: list } });
  same((await answers()).filter((a) => a.atOnce).length > 0 && (await answers()).every((a) => a.userId === null), true, 'a user who goes leaves the questions behind, still as those at once');
}

async function countries() {
  await begin('a new country');
  const fan = await user('fan', []);
  plays('Vale', ['2027-04-10', 'Berlin'], ['2027-06-01', 'Osaka', { country: 'jp' }]);
  await follow(fan, ['Vale']);
  await now();
  await drain();
  same((await claims()).filter((c) => c.includes('Osaka')), ['Vale Osaka: held back (not asked for)'], 'before: nobody has Japan on their list');
  later(2);
  await country(fan, 'jp', 'Japan');
  same([(await now()).asked, await withWorker(() => says(fan))], [0, ['Vale', '']], 'who has just pressed it may press another one; the page says already that it looks');
  minutes(2);
  same([(await now()).asked, engine.asked.at(-1)!.question.beyond], [1, ['jp']], 'then the artist is asked about again, though that is only two days ago');
  await drain();
  same([(await concerts()).filter((c) => c.includes('Osaka')), await withWorker(() => says(fan))], [['06-01 Osaka Hall: web'], ['', '']], 'and the concert is there');
  await storedNow();
  same((await getNews(fan, (await getRelevantConcerts(fan)).concerts, at() - 3600)).size, 0, 'which is no news');
  same((await now()).asked, 0, 'once');
}

async function wrong() {
  await begin('it is busy', 'store', { CONCERT_SEARCH_AT_ONCE: '2' });
  const fan = await user('fan', []);
  await follow(fan, ['Vale']);
  engine.says.set('Vale', 'busy');
  const busy = await now();
  same([busy.stopped, busy.asked], [{ why: 'the API is busy', outcome: 'PARTIAL' }, 1], 'it stops, for some minutes');
  await now();
  await now();
  engine.says.set('Vale', [['2027-04-10', 'Berlin']]);
  same((await now()).answered, 1, 'questions nobody took are not held against the user');

  await begin('a question that failed');
  const other = await user('other', []);
  await follow(other, ['Vale']);
  engine.says.set('Vale', 'broken');
  same([(await now()).failed.length, (await now()).asked, await withWorker(() => says(other))], [1, 0, ['', 'Vale']], 'isn’t repeated at once, and the page doesn’t say that there are none');

  await begin('in the background');
  const waits = await user('waits', []);
  await follow(waits, ['Vale', 'Mire']);
  engine.says.set('Vale', 'key');
  engine.says.set('Mire', 'key');
  const soon = () => quietly(() => withWorker(() => searchSoon({ engine, open })));
  const runs = async () => {
    await until(async () => await prisma.jobRun.count({ where: { job: 'search', outcome: 'RUNNING' } }) === 0); // its end is written down after it
    return (await prisma.jobRun.findMany({ where: { job: 'search' }, orderBy: { id: 'asc' } })).map((r) => `${r.scope} ${r.outcome}`);
  };
  await quietly(() => searchSoon({ engine, open }));
  await mode('keep');
  await soon();
  same([engine.asked.length, await runs()], [0, []], 'not where nothing is stored: without the worker, or while it is only counted');
  await mode('store');
  await soon();
  const before = engine.asked.length;
  await soon();
  same([before > 0, engine.asked.length === before, await runs(), await withWorker(() => says(waits))], [true, true, ['at-once FAILED'], ['', 'Vale Mire']], 'with a key that is refused it pauses, and the page says later');
  await prisma.jobRun.updateMany({ where: { job: 'search' }, data: { finishedAt: { decrement: 3700 } } });
  plays('Vale', ['2027-04-10', 'Berlin']);
  engine.says.set('Mire', []);
  // A run is over, and the database hasn't taken yet how it ended
  const { own } = (globalThis as unknown as { __jobRuns: { own: Set<object> } }).__jobRuns;
  const unwritten = { job: 'search', scope: 'at-once', startedBy: 'user', startedAt: 0, id: null, stopsAt: null, progress: null };
  own.add(unwritten);
  await soon();
  own.delete(unwritten);
  same([engine.asked.length, await runs()], [before, ['at-once FAILED']], 'nor before it is known how the last run ended');
  await soon();
  same([await runs(), (await answers()).filter((a) => a.state === 'CHECKED').length], [['at-once FAILED', 'at-once DONE'], 2], 'and tries again after an hour');
  await soon();
  same((await runs()).length, 2, 'without anybody to ask about there is no run');
  await drain();

  await begin('many answers at the same moment');
  const five = bands(5);
  for (const band of five) plays(band, ['2027-04-10', 'Berlin']);
  await follow(await user('five', []), five);
  engine.together = 5;
  same((await now()).handed, 5, 'each concert is counted');

  for (const [what, how, settings] of [['turns it off', 'off', {}], ['only wants it counted', 'keep', {}], ['takes the key away', 'store', { CONCERT_SEARCH_KEY: '' }]] as const) {
    await begin(`an admin ${what} while it is at work`);
    await follow(await user('seven', []), bands(7));
    const ask = engine.ask.bind(engine);
    engine.ask = async (...args) => { await mode(how, settings); return ask(...args); };
    engine.together = 5;
    const { stopped, asked: count } = await now();
    same([stopped?.why, count <= 5], ['off', true], 'nobody else is asked'); // five are side by side: some may have been booked by then
  }

  await begin('taken back while it waits for MusicBrainz');
  const back = await user('back', []);
  await follow(back, ['Vale']);
  musicbrainz.answer = () => 'unreachable';
  const { sleep } = clock;
  clock.sleep = async (...args) => { await prisma.userArtist.deleteMany({ where: { userId: back } }); return sleep(...args); };
  same([(await now()).asked, (await answers()).length], [0, 0], 'an artist nobody follows any more isn’t asked about');
  clock.sleep = sleep;
  musicbrainz.answer = () => ({ json: { artists: [] } });
  await follow(back, ['Mire']);
  await now();
  later(2);
  await country(back, 'jp', 'Japan');
  minutes(2);
  await prisma.artist.updateMany({ where: { name: `${P}Mire` }, data: { mbidCheckedAt: null } });
  musicbrainz.answer = () => 'unreachable';
  clock.sleep = async (...args) => { await prisma.userActiveCountry.deleteMany({ where: { userId: back } }); return sleep(...args); };
  same([(await now()).asked, (await answers()).length], [0, 1], 'nor a country nobody wants any more');
  clock.sleep = sleep;

  await begin('somebody comes while it is at work');
  const first = await user('first', []);
  await follow(first, ['Vale']);
  let wake = () => {};
  let answer: (() => void) | null = null;
  engine.says.set('Vale', () => new Promise<never>((_, reject) => { answer = () => reject(new Error('made up')); }));
  const run = now({}, () => new Promise((resolve) => { wake = resolve; }));
  await until(() => answer !== null);
  await follow(first, ['Mire']);
  wake();
  await until(() => engine.asked.length === 2);
  same(asked(), ['Vale', 'Mire'], 'they don’t wait for the first one’s answer');
  answer!();
  await run;

  await begin('the server stops after the answer');
  const cut = await user('cut', []);
  await follow(cut, ['Vale']);
  plays('Vale', ['2027-04-10', 'Berlin']);
  const stop = new AbortController();
  await now({ signal: stop.signal, open: async (url) => { stop.abort(new Error('stopped')); return open(url); } }).catch(() => {});
  minutes(40);
  same([(await answers()).map((a) => a.state), await withWorker(() => says(cut))], [['ANSWERED'], ['Vale', '']], 'it is paid for, and not checked: the page still waits');
  await mode('keep');
  same(await withWorker(() => says(cut)), null, 'but not once it is only counted');
  await mode('store');
  same([(await now()).handed, engine.asked.length], [1, 1], 'the next run goes on, and asks nobody');
  await drain();
  same(await concerts(), ['04-10 Berlin Hall: web'], 'and the concert is there');
}

async function known() {
  await begin('who they are');
  const fan = await user('fan', []);
  await follow(fan, ['Vale']);
  const mbid = '11111111-2222-4333-8444-555555555555';
  musicbrainz.answer = (url) => (url.searchParams.has('query') ? { json: { artists: [{ id: mbid, name: `${P}Vale`, score: 100 }] } }
    : { json: { name: `${P}Vale`, disambiguation: 'US doom band', genres: [], area: null, relations: [{ type: 'official homepage', url: { resource: 'https://vale.example/' } }] } });
  await now();
  same([engine.asked[0].question.about, engine.asked[0].question.site], ['US doom band', 'https://vale.example/'], 'MusicBrainz is asked first about somebody who came with the follow');
  same((await prisma.artist.findUniqueOrThrow({ where: { name: `${P}Vale` } })).mbid, mbid, 'and what it says is kept');

  await begin('what others call them');
  const local = await user('local', []);
  await follow(local, ['Vale', 'Mire']);
  const elsewhere = `Вейл ${P}`;
  musicbrainz.answer = (url) => {
    if (url.searchParams.has('query')) return { json: { artists: url.searchParams.get('query')!.includes('Vale') ? [{ id: mbid, name: `${P}Vale`, score: 100 }] : [] } };
    return { json: { name: elsewhere, genres: [], relations: [], aliases: [{ name: `${P}Vale`, type: 'Artist name', primary: true, locale: 'en' }, { name: `${P}Wale`, type: 'Search hint' }] } };
  };
  for (const band of ['Vale', 'Mire']) {
    plays(band, ['2027-04-10', 'Berlin']);
    calledThere.set(tour(band), elsewhere);
  }
  await now();
  same(engine.asked.map(({ artist, question }) => [artist, question.names]).sort(), [['Mire', []], ['Vale', [elsewhere]]], 'the names of other alphabets go with the question');
  same((await claims()).sort(), ['Mire Berlin: not there (artist)', 'Vale Berlin: confirmed'], 'and a page that has only such a name is theirs, not everybody’s');
  same(JSON.parse((await prisma.artistSearch.findFirstOrThrow({ where: { artist: { name: `${P}Vale` } } })).names!), [elsewhere], 'they are kept for the next time');
  calledThere.clear();

  await begin('MusicBrainz is silent');
  await follow(await user('fan', []), ['Vale']);
  musicbrainz.answer = () => 'unreachable';
  same([(await now()).answered, engine.asked[0].question.about ?? null], [1, null], 'then it does without');
  same((await prisma.artistSearch.findFirstOrThrow({ where: { artist: { name: `${P}Vale` } } })).site, null, 'and nothing is made up');
}

async function off() {
  await begin('where it is off', 'off');
  const fan = await user('fan', []);
  await follow(fan, ['Vale']);
  same([await says(fan), await withWorker(() => says(fan))], [null, null], 'the pages say nothing of it');
  await mode('store');
  same(await says(fan), ['', 'Vale'], 'where no job runs by itself nothing is promised at once');
  later(20);
  same(await says(fan), ['', ''], 'and nobody is told of it for ever');
  await crawl(1, 'Vale', '2027-04-10', 'Berlin');
  site.delete(tour('Vale'));
}

async function main() {
  same(START > 0, true, 'a time of its own');
  await followed();
  await many();
  await countries();
  await wrong();
  await known();
  await off();
}
void finish(main);
