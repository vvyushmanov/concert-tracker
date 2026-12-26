/**
 * Integration test for the metadata job (lib/metadata/): MBIDs, Spotify IDs, and what a run does as a
 * whole. The providers are tests/fake-provider.ts. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/metadata-ids.test.ts
 */
import './require-test-db';
import { PrismaClient, type Prisma } from '@prisma/client';
import { fetchMetadata } from '@/lib/metadata/job';
import { prisma } from '@/lib/prisma';
import { clock } from '@/lib/providers/clock';
import { FakeProvider, type Answer } from './fake-provider';

const P = '__test_mdids_';
const DAY = 24 * 3600;
const KEYS = ['FANART_API_KEY', 'SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'];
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

const http = new FakeProvider();
const NOW = Math.floor(Date.now() / 1000);
const stamp = { createdAt: 1, updatedAt: 1 };
const mbid = (n: number) => `39a31de6-763d-48b6-a45c-${String(n).padStart(12, '0')}`;
const ON = 'https://open.spotify.com/artist/';
const [ID, OTHER, THIRD] = ['3o2dn2O0FCVsWDFSh8qxgG', '2ye2Wgw4gimLv2eAKyk1NB', '1RjqzLiwBuxo0ppHMRK3NK'];
const mine: Prisma.ArtistWhereInput = { name: { startsWith: P } };

// -- canned providers --

const DOWN: Answer = { status: 500, text: '' };
const NO_RELEASES: Answer = { json: { releases: [], 'release-count': 0 } };
const hit = (name: string, id: string, more: object = {}) => ({ id, name: P + name, score: 100, ...more });
const hits = (...artists: object[]): Answer => ({ json: { artists } });
/** MusicBrainz's search by name, which knows these. */
const byName = (known: Record<string, string>) => (name: string) => hits(...(known[name] ? [hit(name, known[name])] : []));
const links = (urls: string[], ended: string[] = []): Answer =>
  ({ json: { relations: urls.map((u) => ({ type: 'free streaming', ended: ended.includes(u), url: { resource: u } })) } });
/** Its `url`, for {MBID: [Spotify ID, ...]}: the search, and the look at what it found. */
const linked = (ids: Record<string, string[]>, ended: string[] = []) => (url: URL): Answer => {
  const all = Object.entries(ids).flatMap(([artist, them]) => them.map((id) => ({ artist, id })));
  if (url.searchParams.has('query')) return { json: { urls: all.map(({ id }) => ({ resource: ON + id })) } };
  const asked = url.searchParams.getAll('resource');
  const urls = all.filter(({ id }) => asked.includes(ON + id))
    .map(({ artist, id }) => ({ resource: ON + id, relations: [{ ended: ended.includes(id), artist: { id: artist } }] }));
  return urls.length === 0 ? { status: 404, json: { error: 'Not Found' } } : { json: urls.length === 1 ? urls[0] : { urls } };
};

type By<T> = Answer | ((of: T) => Answer | Promise<Answer>);
interface Providers { search?: By<string>; alone?: By<string>; url?: By<URL>; releases?: Answer; fanart?: By<URL>; other?: By<URL> }
const of = <T,>(by: By<T>, arg: T) => (typeof by === 'function' ? by(arg) : by);
const nameIn = (url: URL) => url.searchParams.get('query')!.slice('artist:"'.length, -1).replace(P, '');
/** What is not said knows nothing. */
function providers({ search = hits(), alone = links([]), url = linked({}), releases = NO_RELEASES, fanart = { json: {} }, other = DOWN }: Providers = {}) {
  http.asked = [];
  http.waits = [];
  http.answer = (u) => {
    if (u.hostname === 'webservice.fanart.tv') return of(fanart, u);
    if (u.hostname !== 'musicbrainz.org') return of(other, u);
    if (u.pathname === '/ws/2/url') return of(url, u);
    if (u.pathname === '/ws/2/release') return releases;
    if (u.pathname === '/ws/2/artist') return of(search, nameIn(u));
    return of(alone, u.pathname.split('/').pop()!);
  };
}
const toMusicBrainz = () => http.asked.filter(({ url }) => url.hostname === 'musicbrainz.org');
const searched = () => [...new Set(toMusicBrainz().filter(({ url }) => url.pathname === '/ws/2/artist').map(({ url }) => nameIn(url)))];
const askedAlone = () => toMusicBrainz().filter(({ url }) => url.pathname.startsWith('/ws/2/artist/')).map(({ url }) => url.pathname.split('/').pop()!);
const linksSearched = () => toMusicBrainz().filter(({ url }) => url.searchParams.get('query')?.startsWith('targetid:'))
  .map(({ url }) => url.searchParams.get('query')!.split(')')[0].slice('targetid:('.length).split(' OR '));

// -- the database --

async function clear() {
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${P}full`);
  await prisma.userArtist.deleteMany({ where: { artist: mine } });
  await prisma.artistConcert.deleteMany({ where: { artist: mine } });
  await prisma.concert.deleteMany({ where: { eventUrl: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.artist.deleteMany({ where: mine });
  await prisma.providerCooldown.deleteMany({});
  await prisma.setting.deleteMany({ where: { key: { in: KEYS } } });
}
const setKey = (key: string) => prisma.setting.upsert({ where: { key }, create: { key, value: 'k', valueType: 'string', ...stamp }, update: { value: 'k' } });
const unpause = () => prisma.providerCooldown.deleteMany({});
const pauseOf = async (provider: string) => (await prisma.providerCooldown.findUnique({ where: { provider } }))?.nextAttemptAt ?? null;

/** Artists, in this order → their ids by short name. */
async function artists(all: Record<string, Partial<Prisma.ArtistCreateInput>>): Promise<Record<string, number>> {
  const ids: Record<string, number> = {};
  for (const [name, data] of Object.entries(all)) ids[name] = (await prisma.artist.create({ data: { name: P + name, ...stamp, ...data } })).id;
  return ids;
}
const plain = (...names: string[]) => artists(Object.fromEntries(names.map((n) => [n, {}])));
const row = (id: number) => prisma.artist.findUniqueOrThrow({ where: { id } });
const change = (id: number, data: Prisma.ArtistUpdateInput) => prisma.artist.update({ where: { id }, data });
const run = (signal?: AbortSignal, own?: Parameters<typeof fetchMetadata>[3]) => fetchMetadata(mine, '[t]', signal, own);

// -- the cases --

async function down() {
  title('every provider down');
  await clear();
  await setKey('FANART_API_KEY');
  const ids = await artists({ Alpha: {}, Beta: { mbid: mbid(2) }, Gamma: {}, Delta: {}, Epsilon: {} });
  const fail = { status: 503, text: '' };
  providers({ search: fail, alone: fail, url: fail, releases: fail, fanart: { status: 429, text: '' } });
  let r = await run();
  eq(r.outcome, 'PARTIAL', 'the run is not done');
  check(/^MusicBrainz: 3 call\(s\) failed, .*paused until .*HTTP 503.*fanart\.tv: 1 call\(s\) failed \(last: HTTP 429/.test(r.error ?? ''), `and says which provider failed, and how (${r.error})`);
  const without = [ids.Alpha, ids.Gamma, ids.Delta, ids.Epsilon];
  const untouched = async () => (await Promise.all(without.map(row))).every((a) => a.mbid === null && a.mbidCheckedAt === null);
  check(await untouched(), 'no MBID and no "not found" stamp');
  const beta = await row(ids.Beta);
  eq([beta.imageUrl, beta.imageCheckedAt, beta.spotifyCheckedAt], [null, null, null], 'no other stamp either');
  eq(toMusicBrainz().length, 9, '3 lookups of 3 attempts, then it is left alone');
  check((await pauseOf('musicbrainz') ?? 0) > http.now / 1000, 'the pause is stored');

  providers({ search: byName({ Alpha: mbid(1) }) });
  r = await run();
  eq([toMusicBrainz().length, r.outcome], [0, 'PARTIAL'], 'the next run keeps to the pause and asks nobody there');
  check(/^MusicBrainz: \d+ lookup\(s\) skipped \(paused until /.test(r.error ?? '') && await untouched(), `and stamps nobody it skipped (${r.error})`);

  await unpause();
  providers({ search: byName({ Alpha: mbid(1).toUpperCase() }), fanart: (u) => ({ json: u.pathname.endsWith(mbid(2)) ? { artistthumb: [{ url: 'https://img/beta.jpg', likes: '3' }] } : {} }) });
  r = await run();
  eq([r.outcome, r.error], ['DONE', null], 'every provider answers');
  const [alpha, gamma, after] = [await row(ids.Alpha), await row(ids.Gamma), await row(ids.Beta)];
  eq([alpha.mbid, alpha.mbidSource], [mbid(1), 'musicbrainz'], 'an MBID from MusicBrainz');
  eq([gamma.mbid, gamma.mbidCheckedAt !== null], [null, true], 'only a real "not found" is stamped');
  eq([after.mbid, after.imageUrl, searched().includes('Beta')], [mbid(2), 'https://img/beta.jpg', false], 'a stored MBID stays, and is not asked about');
  eq([alpha.imageUrl, alpha.imageCheckedAt !== null], [null, true], 'no image for the new MBID: stamped');

  providers();
  await run();
  eq(searched(), [], 'who was asked about lately is not asked again');
  await change(ids.Gamma, { mbidCheckedAt: NOW - 31 * DAY });
  await run();
  eq(searched(), ['Gamma'], 'after a month it is');
}

async function namesakes() {
  title('the MBID for an ID the user chose');
  await clear();
  const chosen = (n: number) => ({ spotifyId: String(n).repeat(22), spotifyIdSource: 'user' });
  const ids = await artists({ linked: chosen(4), byname: chosen(5), other: chosen(6) });
  const search = byName({ linked: mbid(21), byname: mbid(20), other: mbid(21) });
  const alone = (id: string) => links(id === mbid(21) ? [ON + THIRD] : []);
  const rows = () => Promise.all(Object.values(ids).map(row));
  providers({ search, alone, url: DOWN });
  let r = await run();
  eq([r.outcome, searched(), (await rows()).map((a) => a.mbidCheckedAt)], ['PARTIAL', [], [null, null, null]], 'no answer about the links: nothing is guessed by name');
  await unpause();
  providers({ search, alone, url: linked({ [mbid(22)]: ['4'.repeat(22)] }) });
  r = await run();
  const [a, b, c] = await rows();
  eq([a.mbid, searched().includes('linked')], [mbid(22), false], 'by the link first, not by the name');
  eq(b.mbid, mbid(20), 'by the name, if nobody is linked to the ID');
  eq([c.mbid, c.mbidCheckedAt !== null], [null, true], 'but not one who is somebody else on Spotify');
  check(r.outcome === 'DONE' && r.summary!.startsWith('2 MBID(s) found, 1 artist(s) not on MusicBrainz'), `(${r.summary})`);

  title('somebody nobody there is');
  await clear();
  const own = await artists({ Vale: { mbidSource: 'none' }, Linked: { mbidSource: 'none', spotifyId: '5'.repeat(22), spotifyIdSource: 'user' } });
  providers({ search: (name) => hits(hit(name, mbid(30))), url: linked({ [mbid(31)]: ['5'.repeat(22)] }) });
  await run();
  eq([(await row(own.Vale)).mbid, (await row(own.Vale)).mbidCheckedAt !== null, searched()], [null, true, []], 'who added them said so: nobody of that name is taken for them');
  eq((await row(own.Linked)).mbid, mbid(31), 'only one who is them on Spotify');

  title('an MBID that was a stranger\'s');
  await clear();
  const nick = await artists({ Nick: { mbidSource: 'rejected' }, Fresh: {} });
  const alias = (name: string) => ({ id: mbid(40), name: 'Somebody', aliases: [{ name: P + name }], score: 100 });
  providers({ search: (name) => hits(alias(name)) });
  await run();
  eq([(await row(nick.Nick)).mbid, (await row(nick.Nick)).mbidSource], [null, 'rejected'], 'an alias of somebody else is not enough');
  eq((await row(nick.Fresh)).mbid, mbid(40), 'for any other artist it is');
  await change(nick.Nick, { mbidCheckedAt: null });
  providers({ search: (name) => hits(alias(name), { ...hit(name, mbid(41)), score: 95 }) });
  await run();
  eq([(await row(nick.Nick)).mbid, (await row(nick.Nick)).mbidSource], [mbid(41), 'musicbrainz'], 'an artist of this very name is');
}

async function spotifyIds() {
  title('looking up Spotify IDs');
  await clear();
  const long = NOW - 40 * DAY;
  const ids = await artists({
    plain: { mbid: mbid(0) }, upcoming: { mbid: mbid(1) }, followed: { mbid: mbid(2) }, 'no-mbid': { mbidCheckedAt: NOW },
    'has-one': { mbid: mbid(4), spotifyId: OTHER }, asked: { mbid: mbid(5), spotifyCheckedAt: NOW - DAY }, 'long-ago': { mbid: mbid(6), spotifyCheckedAt: long },
  });
  const user = await prisma.user.create({ data: { username: `${P}user`, hashedPassword: 'x', ...stamp } });
  await prisma.userArtist.create({ data: { userId: user.id, artistId: ids.followed, ...stamp } });
  const { id: countryId } = await prisma.country.upsert({ where: { name: 'Germany' }, create: { name: 'Germany', code: 'de', ...stamp }, update: {} });
  const { id: cityNormalizedId } = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}city`, countryId, ...stamp } });
  const city = await prisma.cityMapping.create({ data: { originalCity: `${P}city`, countryId, cityNormalizedId, source: 'manual', ...stamp } });
  const concert = await prisma.concert.create({ data: {
    eventName: 'x', eventUrl: `${P}concert`, dateStart: NOW + DAY, dateEnd: NOW + DAY, venue: 'x', performers: '[]', ticketLinks: '[]', cityMappingId: city.id, countryId, ...stamp,
  } });
  await prisma.artistConcert.create({ data: { artistId: ids.upcoming, concertId: concert.id, isPrimary: true, createdAt: 1 } });
  const all = async () => Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([n, id]) => [n, await row(id)] as const)));

  providers({ url: linked({ [mbid(2)]: [ID] }) });
  let r = await run();
  eq(linksSearched(), [[mbid(2), mbid(1), mbid(6), mbid(0)]], 'followed, then on a concert, then the newest; not without MBID, with an ID, or asked lately');
  eq(askedAlone(), [mbid(1), mbid(6), mbid(0)], 'who has no link there is asked about alone');
  let now = await all();
  eq([now.followed.spotifyId, now.followed.spotifyIdSource, now.followed.spotifyCheckedAt], [ID, 'musicbrainz', null], 'the ID is stored');
  check(now.upcoming.spotifyId === null && now.upcoming.spotifyCheckedAt! >= NOW, 'and so is that there is none');
  check(r.summary!.includes('1 Spotify link(s) found, 3 artist(s) without one'), `(${r.summary})`);

  const found = linked({ [mbid(0)]: [ID], [mbid(6)]: [ID] });
  // It answered the search, so it isn't down: the next run is soon enough for the ones it left out
  const failures: [string, Providers, string][] = [
    ['the search', { url: DOWN }, 'PARTIAL'], ['each of them', { alone: DOWN }, 'DONE'],
    ['whether a link is good', { url: (u) => (u.searchParams.has('query') ? found(u) : DOWN), alone: DOWN }, 'PARTIAL'],
  ];
  for (const [what, down, outcome] of failures) {
    await change(ids.plain, { spotifyCheckedAt: null });
    await change(ids['long-ago'], { spotifyCheckedAt: long });
    await unpause();
    providers(down);
    r = await run();
    now = await all();
    eq([r.outcome, now.plain.spotifyCheckedAt, now['long-ago'].spotifyCheckedAt, now.plain.spotifyId], [outcome, null, long, null], `no answer to ${what}: nothing is stored`);
  }
  await unpause();
  providers({
    url: linked({ [mbid(6)]: [OTHER, THIRD], [mbid(0)]: [ID], [mbid(3)]: ['0'.repeat(22)] }, [OTHER, ID]),
    alone: links([ON + ID], [ON + ID]),
  });
  await run();
  now = await all();
  eq(now['long-ago'].spotifyId, THIRD, 'of two links, the one that is still good');
  eq([askedAlone(), now.plain.spotifyId, now.plain.spotifyCheckedAt !== null], [[mbid(0)], null, true], 'one that has ended is none');
  eq(now['has-one'].spotifyId, OTHER, 'an ID that is there stays');
  providers();
  await run();
  eq(toMusicBrainz().filter(({ url }) => url.pathname !== '/ws/2/release').length, 0, 'then there is nothing to ask');
  await change(ids.plain, { spotifyCheckedAt: null });
  providers({ url: linked({ [mbid(0)]: [ID] }) });
  await run();
  eq([(await row(ids.plain)).spotifyId, askedAlone()], [ID, []], 'one link comes alone, without a list');

  title('more than are asked about alone');
  await clear();
  await prisma.artist.createMany({ data: Array.from({ length: 103 }, (_, i) => ({ name: `${P}${i}`, mbid: mbid(100 + i), imageCheckedAt: NOW, ...stamp })) });
  providers();
  r = await run();
  eq([linksSearched().map((b) => b.length), askedAlone().length], [[50, 50, 3], 100], '50 at once in the search, then 100 alone');
  const left = await prisma.artist.findMany({ where: { AND: [mine, { spotifyCheckedAt: null }] }, orderBy: { id: 'asc' }, select: { name: true } });
  eq(left.map((a) => a.name.replace(P, '')), ['0', '1', '2'], 'the oldest wait, and the search alone does not say "none"');
  eq([r.outcome, r.error], ['DONE', null], 'that is no failure');
}

async function meanwhile() {
  title('somebody changes an artist while the provider is asked');
  await clear();
  const ids = await plain('Changed', 'Next', 'Filled', 'Unknown', 'Last');
  const known = byName({ Changed: mbid(1), Next: mbid(2), Filled: mbid(3), Last: mbid(5) });
  providers({
    search: async (name) => {
      if (name === 'Changed' || name === 'Unknown') await change(ids[name], { updatedAt: 2 });
      if (name === 'Filled') await change(ids.Filled, { mbid: mbid(33), mbidSource: 'lastfm' });
      return known(name);
    },
  });
  let r = await run();
  const now = await Promise.all(Object.values(ids).map(row));
  eq(now.map((a) => a.mbid), [mbid(1), mbid(2), mbid(33), null, mbid(5)], 'an MBID stored meanwhile stays; any other change does not matter');
  eq([now[3].mbidCheckedAt !== null, r.outcome, r.error], [true, 'DONE', null], 'a "not found" is stamped all the same, and that is no failure');

  for (const [what, data] of [['another MBID', { mbid: mbid(8) }], ['an ID', { spotifyId: OTHER }]] as const) {
    await clear();
    const { one } = await artists({ one: { mbid: mbid(7) } });
    providers({ alone: async () => { await change(one, data); return links([ON + ID]); } });
    r = await run();
    eq([(await row(one)).spotifyId, r.outcome], ['spotifyId' in data ? OTHER : null, 'DONE'], `${what} stored meanwhile: what was found is dropped`);
  }
}

async function stopped() {
  title('a run that is stopped, or can not save');
  await clear();
  const ids = await plain('Known', 'Unknown', 'Third', 'Fourth');
  const search = byName({ Known: mbid(1) });
  const stop = new AbortController();
  providers({ search: (name) => { if (name === 'Third') stop.abort(); return search(name); } });
  let r = await run(stop.signal, { progress: null });
  eq(r, { outcome: 'PARTIAL', summary: null, error: 'stopped at its deadline, at step 1 of 4, looking for artists on MusicBrainz: 2 of 4 artists, 1 found' }, 'it says how far it has come');
  const stamped = async () => (await Promise.all(Object.values(ids).map(row))).map((a) => a.mbid ?? (a.mbidCheckedAt ? 'checked' : 'waits'));
  eq(await stamped(), [mbid(1), 'checked', 'waits', 'waits'], 'and keeps what it found');

  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${P}full BEFORE UPDATE ON Artist FOR EACH ROW
    IF NEW.id = ${ids.Third} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the disk is full'; END IF`);
  providers({ search });
  r = await run().finally(() => prisma.$executeRawUnsafe(`DROP TRIGGER ${P}full`));
  eq(searched(), ['Third', 'Fourth'], 'the next run asks only about the rest');
  eq([r.outcome, r.error], ['FAILED', '1 answer(s) could not be saved'], 'an answer that can not be saved: failed');
  check(r.summary!.startsWith('0 MBID(s) found, 1 artist(s) not on MusicBrainz'), `(${r.summary})`);
  eq(await stamped(), [mbid(1), 'checked', 'waits', 'checked'], 'the others are stored');
  providers({ search });
  r = await run();
  eq([searched(), await stamped()], [['Third'], [mbid(1), 'checked', 'checked', 'checked']], 'the one after it asks about that one again');
  eq(r, { outcome: 'DONE', summary: '0 MBID(s) found, 1 artist(s) not on MusicBrainz, 0 image(s) found, 0 without one', error: null }, 'the words of a good run');
}

async function words() {
  title('the words of a result');
  await clear();
  await plain('one');
  providers({ search: DOWN });
  let r = await run();
  eq(r, { outcome: 'PARTIAL', summary: '0 MBID(s) found, 0 artist(s) not on MusicBrainz, 0 image(s) found, 0 without one', error: 'MusicBrainz: 1 call(s) failed (last: HTTP 500 (server error))' }, 'a provider that is down');
  providers();
  r = await fetchMetadata({ id: 999999999 }, '[t]');
  eq([r.outcome, r.summary, r.error ?? null, http.asked.length], ['DONE', 'no such artists', null, 0], 'an artist who is gone');
}

/** A migration comes in during every request and every pause: it must not have to wait (#130). */
async function transactions() {
  title('no transaction is open while a provider is asked');
  await clear();
  const migrations = new PrismaClient({ datasources: { db: { url: `${process.env.DATABASE_URL}?connection_limit=1` } } });
  await migrations.$executeRawUnsafe('SET SESSION lock_wait_timeout = 1');
  const TABLES = ['User', 'UserArtist', 'Artist', 'ArtistConcert', 'Concert', 'Setting', 'ProviderCooldown'];
  const blockedTables = async () => {
    const blocked: string[] = [];
    for (const table of TABLES) {
      // FORCE rebuilds a table as it is
      await migrations.$executeRawUnsafe(`ALTER TABLE \`${table}\` FORCE`).catch((e) => { if (!String(e.message).includes('1205')) throw e; blocked.push(table); });
    }
    return blocked;
  };
  const control = await prisma.$transaction(async (tx) => {
    await tx.artist.findFirst();
    await tx.concert.findFirst();
    return blockedTables();
  }, { timeout: 30_000 });
  eq(control, ['Artist', 'Concert'], 'the control: a migration waits for a transaction that has read');

  for (const key of KEYS) await setKey(key);
  const ids = await artists({ Found: {}, Unknown: {}, Pictured: { mbid: mbid(13) }, Covered: { mbid: mbid(14), spotifyId: ID } });
  // Paused for a few more seconds: the image step waits for it
  await prisma.providerCooldown.create({ data: { provider: 'fanart', nextAttemptAt: Math.floor(http.now / 1000) + 25, reason: 'x', updatedAt: 0 } });
  const came: string[] = [];
  const waited: string[] = [];
  const migrate = async (during: string) => {
    came.push(during);
    const blocked = await blockedTables();
    if (blocked.length > 0) waited.push(`${during}: ${blocked}`);
  };
  const sleep = clock.sleep;
  clock.sleep = async (ms, signal) => { await migrate('a pause'); await sleep(ms, signal); };
  const release = { id: mbid(50), status: 'Official', 'cover-art-archive': { front: true } };
  providers({
    search: byName({ Found: mbid(11) }),
    fanart: (u) => ({ json: u.pathname.endsWith(mbid(13)) ? { artistthumb: [{ url: 'https://img/a.jpg', likes: '1' }] } : {} }),
    releases: { json: { releases: [release], 'release-count': 1 } },
    other: (u) => ({ json: u.hostname === 'accounts.spotify.com' ? { access_token: 't', expires_in: 3600 }
      : u.hostname === 'api.spotify.com' ? { artists: [{ images: [] }] }
      : { images: [{ id: 42, front: true, thumbnails: { 500: 'x' } }] } }),
  });
  const answer = http.answer;
  http.answer = async (u) => { await migrate(u.hostname); return answer(u); };
  const r = await run().finally(() => { clock.sleep = sleep; });
  await migrations.$disconnect();
  eq([r.outcome, r.error], ['DONE', null], 'the run does its work');
  eq([(await row(ids.Found)).mbid, (await row(ids.Pictured)).imageUrl], [mbid(11), 'https://img/a.jpg'], 'MBIDs and images are stored');
  eq([...new Set(came)].sort(), ['a pause', 'accounts.spotify.com', 'api.spotify.com', 'archive.org', 'musicbrainz.org', 'webservice.fanart.tv'], 'migrations came in at every provider and in pauses');
  eq(waited, [], `none had to wait (${came.length} came in)`);
}

let settings: Awaited<ReturnType<typeof prisma.setting.findMany>> = [];
async function main() {
  settings = await prisma.setting.findMany({ where: { key: { in: KEYS } } });
  for (const part of [down, namesakes, spotifyIds, meanwhile, stopped, words, transactions]) await part();
}

const alive = setInterval(() => {}, 1000);
main()
  .catch((e) => { bad++; real.error(e); })
  .finally(async () => {
    await clear();
    if (settings.length > 0) await prisma.setting.createMany({ data: settings });
    await prisma.$disconnect();
    clearInterval(alive);
    real.log(`\n${passed} passed, ${bad} failed`);
    process.exit(bad ? 1 : 0);
  });
