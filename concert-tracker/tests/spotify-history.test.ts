/**
 * The user's own history file (#180) in the database: beside the plays collected from the API, counted
 * once, loaded twice, broken off. Reading it: tests/spotify-history-file.test.ts. Spotify is
 * tests/fake-spotify.ts.
 *   DATABASE_URL=… npx tsx tests/spotify-history.test.ts
 */
import './require-test-db';
import { withPlays } from '@/lib/plays';
import { prisma } from '@/lib/prisma';
import { APP_KEYS, disconnect, getSpotifyState } from '@/lib/spotify/account';
import { collectPlays } from '@/lib/spotify/collect';
import { recountPlays } from '@/lib/spotify/count';
import { findRenamed } from '@/lib/spotify/names';
import { finishHistory, storePart } from '@/lib/spotify/history';
import { parts, type Play } from '@/lib/spotify/historyFile';
import { connect } from './connect-spotify';
import { FAKE_APP, FakeSpotify, idOf } from './fake-spotify';

const P = '__test_sphistory_';
const MINUTE = 60;
const DAY = 86_400;
const YEAR = 365 * DAY;
const now = Math.floor(Date.now() / 1000);

const log = console.log;
console.log = (...line) => { if (!/^\[job/.test(String(line[0]))) log(...line); };
console.warn = () => {};

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function cleanup() {
  await prisma.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  await prisma.providerCooldown.deleteMany({ where: { provider: 'spotify' } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
}

const spotify = new FakeSpotify();
const A = `${P}Alpha`;
const B = `${P}Beta`;
const song = (artist: string, name = 'a song') => idOf(`${artist} ${name}`);

async function main() {
  await cleanup();
  process.env.AUTH_SECRET = 'test-secret';
  process.env.SPOTIFY_ACCOUNTS_URL = process.env.SPOTIFY_API_URL = await spotify.listen();
  await prisma.setting.createMany({ data: APP_KEYS.map((key, i) => ({ key, value: [FAKE_APP.clientId, FAKE_APP.clientSecret][i], valueType: 'string', createdAt: now, updatedAt: now })) });
  const alpha = (await prisma.artist.create({ data: { name: A } })).id;

  const makeUser = async (name: string, stats: object = {}) => {
    const { id } = await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', createdAt: now, updatedAt: now } });
    await prisma.userArtist.create({ data: { userId: id, artistId: alpha, createdAt: now, updatedAt: now, ...stats } });
    return id;
  };
  const load = async (userId: number, plays: Play[], ranges: [number, number][], size?: number) => {
    for (const part of parts({ plays: [...plays].sort((a, b) => a[0] - b[0]), ranges: ranges.map(([from, to]) => ({ from, to })) }, size)) await storePart(userId, part);
    await finishHistory(userId);
  };
  const shown = async (userId: number) => {
    const { playcount, playcount12month } = withPlays(await prisma.userArtist.findUniqueOrThrow({ where: { userId_artistId: { userId, artistId: alpha } } }));
    return [playcount, playcount12month];
  };
  const stored = async (userId: number) => (await prisma.spotifyPlay.findMany({ where: { userId }, orderBy: { playedAt: 'asc' } })).map((p) => [p.source, p.playedAt - now]);
  const file = async (userId: number) => (await getSpotifyState(userId)).file.map((r) => [r.from - now, r.to - now]);

  log('\nbeside what was collected');
  const ann = await makeUser('ann');
  spotify.account('ann').plays = [-5 * DAY, -4 * DAY, -3 * DAY, -2 * DAY, -DAY].map((at) => ({ artist: A, at: now + at }));
  await connect(ann, FAKE_APP, 'ann', 'https://x.example/', now);
  await collectPlays(ann, now);
  eq(await stored(ann), [-5, -4, -3, -2, -1].map((d) => ['api', d * DAY]), 'five are collected');
  // The file has the end of each play where the API has its beginning. It was made two days ago.
  const history: Play[] = [-3 * YEAR, -2 * YEAR, -5 * DAY + 200, -4 * DAY + 200, -3 * DAY + 200, -2 * DAY - 10].map((at) => [now + at, A, song(A)]);
  await load(ann, history, [[now - 3 * YEAR, now - 2 * DAY - 10]], 2);
  eq(await stored(ann), [...history.map(([at]) => ['file', at - now]), ['api', -DAY]], 'the file replaces them as far as it goes, also the one it saw a moment earlier');
  eq([await file(ann), await shown(ann)], [[[-3 * YEAR, -2 * DAY - 10]], [7, 5]], 'its parts are one time; every play counts once');
  const before = await stored(ann);
  spotify.account('ann').plays.push({ artist: A, at: now + 100 });
  eq(await collectPlays(ann, now + DAY), { stored: 1 }, 'the next look finds one new play');
  eq(await stored(ann), [...before, ['api', 100]], 'and brings none of the others back');

  log('\nagain, and a newer one');
  await load(ann, history, [[now - 3 * YEAR, now - 2 * DAY - 10]], 3);
  eq(await stored(ann), [...before, ['api', 100]], 'the same file changes nothing');
  const newer: Play[] = [...history, [now - DAY + 150, A, song(A)]];
  await load(ann, newer, [[now - 3 * YEAR, now - DAY + 150]]);
  eq([await stored(ann), await file(ann)], [[...newer.map(([at]) => ['file', at - now]), ['api', 100]], [[-3 * YEAR, -DAY + 150]]], 'a newer one goes on from there');

  log('\nat the end of the file');
  const eve = await makeUser('eve');
  await prisma.spotifyPlay.createMany({ data: [[5 * MINUTE, 'x'], [5 * MINUTE, 'y'], [40 * MINUTE, 'x']].map(([after, track]) => ({ userId: eve, playedAt: now - DAY + Number(after), trackId: song(A, String(track)), artistName: A, source: 'api' })) });
  await load(eve, [[now - DAY, A, song(A, 'x')]], [[now - 2 * DAY, now - DAY]]);
  eq((await stored(eve)).map(([source, at]) => [source, (Number(at) + DAY) / MINUTE]), [['file', 0], ['api', 5], ['api', 40]], 'the same song within a quarter of an hour is the same play; another song, or later, is not');

  log('\nsingle files of it');
  const bob = await makeUser('bob');
  await prisma.spotifyPlay.create({ data: { userId: bob, playedAt: now - 50 * DAY, trackId: song(A), artistName: A, source: 'api' } });
  await load(bob, [[now - 100 * DAY, A, song(A)], [now - 20 * DAY, A, song(A)]], [[now - 100 * DAY, now - 60 * DAY], [now - 40 * DAY, now - 20 * DAY]]);
  eq([await file(bob), (await stored(bob)).length], [[[-100 * DAY, -60 * DAY], [-40 * DAY, -20 * DAY]], 3], 'what was collected between two of them stays');
  await load(bob, [[now - 50 * DAY, A, song(A)]], [[now - 60 * DAY, now - 40 * DAY]]);
  eq([await file(bob), (await stored(bob)).map(([source]) => source)], [[[-100 * DAY, -20 * DAY]], ['file', 'file', 'file']], 'until the one between them comes too');

  log('\ntwelve months');
  const lastfm = { playcount: 50, playcount12month: 40, playcountAt: now - 30 * DAY };
  const cat = await makeUser('cat', lastfm);
  const plays: Play[] = [-2 * YEAR, -200 * DAY, -100 * DAY, -10 * DAY].map((at) => [now + at, A, song(A)]);
  await load(cat, plays, [[now - 2 * YEAR, now - 10 * DAY]]);
  eq(await shown(cat), [51, 40], 'without a connection the file ends sometime: the larger number');
  await connect(cat, FAKE_APP, 'cat', 'https://x.example/', now);
  // Spotify remembers fifty plays: those since eight days ago. The file ended two days before that
  spotify.account('cat').plays = Array.from({ length: 50 }, (_, i) => ({ artist: B, at: now - 8 * DAY + i * 60 }));
  await collectPlays(cat, now);
  await recountPlays(cat, now);
  eq(await shown(cat), [51, 40], 'with one that begins after the end of the file, some between them may be missing');
  await prisma.spotifyAccount.update({ where: { userId: cat }, data: { wholeSince: now - 10 * DAY } });
  await recountPlays(cat, now);
  eq(await shown(cat), [51, 3], "with one from before it, everything of the year is known: Spotify's own; all time stays the larger one");
  await recountPlays(cat, now + 8 * DAY);
  eq(await shown(cat), [51, 40], 'not once Spotify has given no answer for a week');
  await prisma.spotifyAccount.update({ where: { userId: cat }, data: { gapFrom: now - 9 * DAY, gapTo: now - 8 * DAY, wholeSince: now - 8 * DAY } });
  await recountPlays(cat, now);
  eq(await shown(cat), [51, 40], 'not while some may be missing');
  await load(cat, [...plays, [now - 7 * DAY, A, song(A)]], [[now - 2 * YEAR, now - 7 * DAY]]);
  eq([(await getSpotifyState(cat)).account?.gap, await shown(cat)], [null, [52, 4]], 'a newer file fills the gap');
  const dan = await makeUser('dan', lastfm);
  spotify.account('dan').plays = [{ artist: B, at: now - 12 * DAY }]; // from before the file's end: only its beginning is too late
  await connect(dan, FAKE_APP, 'dan', 'https://x.example/', now);
  await load(dan, plays.slice(1), [[now - 200 * DAY, now - 10 * DAY]]);
  await collectPlays(dan, now);
  await recountPlays(dan, now);
  eq(await shown(dan), [51, 40], 'nor when the file is younger than a year');

  const jon = await makeUser('jon', lastfm);
  spotify.account('jon').plays = Array.from({ length: 50 }, (_, i) => ({ artist: B, at: now - 8 * DAY + i * 60 }));
  await connect(jon, FAKE_APP, 'jon', 'https://x.example/', now);
  await collectPlays(jon, now);
  await load(jon, plays, [[now - 2 * YEAR, now - 10 * DAY]]);
  eq([(await getSpotifyState(jon)).account?.gap, await shown(jon)], [null, [51, 40]], 'nor when the file ends before the first collected play, whichever came first');
  const hal = await makeUser('hal', lastfm);
  spotify.account('hal').plays = [-12, -9, -1].map((d) => ({ artist: A, at: now + d * DAY }));
  await connect(hal, FAKE_APP, 'hal', 'https://x.example/', now);
  await collectPlays(hal, now);
  await load(hal, plays, [[now - 2 * YEAR, now - 10 * DAY]]);
  eq(await shown(hal), [53, 5], 'the usual way: connected first, and the file comes later');

  log('\ncompilations');
  const fay = await makeUser('fay');
  await prisma.spotifyPlay.create({ data: { userId: bob, playedAt: now - 1, trackId: song('known'), artistName: A, artistId: idOf(A), source: 'api' } });
  spotify.songs.set(song('asked'), A).set(song('other'), B);
  const compilation: Play[] = ['known', 'asked', 'other', 'gone'].map((name, i) => [now - (i + 1) * DAY, 'Various Artists', song(name)]);
  await load(fay, compilation, [[now - 9 * DAY, now - DAY]]);
  const names = async () => (await prisma.spotifyPlay.findMany({ where: { userId: fay }, orderBy: { playedAt: 'desc' } })).map((p) => p.artistName.replace(P, ''));
  eq(await names(), ['Alpha', 'Various Artists', 'Various Artists', 'Various Artists'], 'a song somebody has played is known');
  await connect(fay, FAKE_APP, 'fay', 'https://x.example/', now);
  await load(fay, compilation, [[now - 9 * DAY, now - DAY]]);
  eq([await names(), await shown(fay)], [['Alpha', 'Alpha', 'Beta', 'Various Artists'], [2, 2]], 'Spotify is asked about the others; loaded again they are the same plays');

  const ida = await makeUser('ida');
  await prisma.spotifyPlay.create({ data: { userId: ida, playedAt: now - 2 * DAY + 100, trackId: song('mine'), artistName: A, artistId: idOf(A), source: 'api' } });
  await load(ida, [[now - 2 * DAY, 'Various Artists', song('mine')], [now - 2 * DAY + 900, B, song('mine')]], [[now - 9 * DAY, now - DAY]]);
  eq((await prisma.spotifyPlay.findMany({ where: { userId: ida }, orderBy: { playedAt: 'asc' } })).map((p) => [p.source, p.artistName, p.artistId]), [['file', A, idOf(A)], ['file', A, idOf(A)]], 'what a collected play knew of the song goes to the one of the file that replaces it');

  const kim = await makeUser('kim');
  const odd = `${P}"Mötley" \\ 🤘`;
  await load(kim, [[now - 2 * DAY, odd, 'local']], [[now - 9 * DAY, now - DAY]]);
  eq((await prisma.spotifyPlay.findMany({ where: { userId: kim } })).map((p) => [p.artistName, p.artistId]), [[odd, null]], 'a name arrives as it is');

  log('\nwritten differently on Spotify');
  const follow = async (userId: number, name: string, spotifyId: string | null, stats: object = {}) => {
    const { id } = await prisma.artist.upsert({ where: { name: P + name }, update: {}, create: { name: P + name, spotifyId, spotifyIdSource: spotifyId && 'musicbrainz' } });
    await prisma.userArtist.create({ data: { userId, artistId: id, createdAt: now, updatedAt: now, ...stats } });
    return async () => withPlays(await prisma.userArtist.findUniqueOrThrow({ where: { userId_artistId: { userId, artistId: id } } })).playcount;
  };
  /** One that can be Spotify's: 22 digits of 128 bits. */
  const there = (name: string) => `0${idOf(name).slice(1)}`;
  const [cyrillic, latin, id] = ['Король', `${P}Korol`, there('korol')];
  spotify.names.set(id, latin);
  const lea = await makeUser('lea');
  const korol = await follow(lea, cyrillic, id, { playcount: 10, playcount12month: 1, playcountAt: now - 30 * DAY });
  const korolPlays: Play[] = [-100, -10, -5].map((d) => [now + d * DAY, latin, song(latin)]);
  const again = async () => {
    await findRenamed(lea);
    await recountPlays(lea, now);
    return korol();
  };
  const strange = { id, name: null, images: [] };
  spotify.artistAnswers = [{ status: 500 }, { status: 200, body: { artists: [strange] } }, { status: 429, retryAfter: 3600 }];
  await load(lea, korolPlays, [[now - 2 * YEAR, now - DAY]]);
  eq([await korol(), await again(), await again()], [10, 10, 10], 'without an answer nobody knows whose plays they are');
  eq([await again(), spotify.asked.length], [10, 0], 'and Spotify is left alone as long as it wants');
  await prisma.providerCooldown.deleteMany({ where: { provider: 'spotify' } });
  eq([await again(), spotify.asked.length], [12, 1], 'then the plays of a file loaded before are theirs');
  await load(lea, [...korolPlays, [now - DAY, latin, song(latin)]], [[now - 2 * YEAR, now - DAY]]);
  eq([await korol(), spotify.asked.length], [13, 1], 'a newer file too, and Spotify is not asked again');

  const mia = await makeUser('mia');
  const byId = await follow(mia, cyrillic, id);
  await load(mia, korolPlays, [[now - 2 * YEAR, now - DAY]]);
  eq(await byId(), 3, 'they follow nobody else it could be');
  const byName = await follow(mia, 'Korol', null);
  await recountPlays(mia, now);
  eq([await byId(), await byName()], [0, 3], 'now they follow somebody of that very name: the file means them');
  await prisma.spotifyPlay.create({ data: { userId: mia, playedAt: now, trackId: song(latin), artistName: latin, artistId: id, source: 'api' } });
  await recountPlays(mia, now);
  eq([await byId(), await byName()], [1, 3], 'a collected play has the ID, and counts for one of the two only');

  await prisma.spotifyPlay.updateMany({ where: { userId: mia, source: 'file' }, data: { artistId: null } });
  await findRenamed(mia);
  eq(await prisma.spotifyPlay.count({ where: { userId: mia, source: 'file', artistId: null } }), 3, 'and the file keeps its plays without the ID of the other');

  const oda = await makeUser('oda');
  const both = [await follow(oda, 'Один', there('one')), await follow(oda, 'Два', there('two'))];
  spotify.names.set(there('one'), `${P}Same`).set(there('two'), `${P}SAME`);
  await load(oda, [[now - 5 * DAY, `${P}Same`, song('Same')]], [[now - YEAR, now - DAY]]);
  eq([await both[0](), await both[1]()], [0, 0], 'a name that two of them have on Spotify counts for neither');

  const ned = await makeUser('ned');
  const [first, second] = [await follow(ned, 'Twin', idOf('twin')), await follow(ned, 'Twin II', idOf('twin'))];
  const other = await follow(ned, 'Namesake', idOf('ours'));
  await prisma.spotifyPlay.createMany({ data: [['Twin II', 'twin'], ['Twin 2', 'twin'], ['Namesake', 'another']].map(([name, whose], i) => ({ userId: ned, playedAt: now - i, trackId: song(name), artistName: P + name, artistId: idOf(whose), source: 'api' })) });
  await recountPlays(ned, now);
  eq([await first(), await second(), await other()], [1, 1, 1], 'two spellings with one ID: the one with the name, else the first; a name counts also when the ID is unknown here');

  log('\ndeleted');
  await disconnect(ann, { plays: true });
  eq([await stored(ann), await file(ann), await shown(ann)], [[], [], [0, 0]], 'with everything else from Spotify');

  log('\na long history');
  const gus = await makeUser('gus');
  const many = Array.from({ length: 60_000 }, (_, i): Play => [now - 10 * YEAR + i * 5000, i % 10 ? `${P}${i % 700}` : A, song(String(i % 5000))]);
  // Half a year of them was collected
  await prisma.spotifyPlay.createMany({ data: many.slice(-3000).map(([at, artistName, trackId]) => ({ userId: gus, playedAt: at - 200, trackId, artistName, source: 'api' })) });
  // What the database itself holds: its server gives it 256 MB, and a statement with a place for each value took 190 of them
  const memory = async () => Number((await prisma.$queryRaw<{ Value: string }[]>`SHOW GLOBAL STATUS LIKE 'Memory_used'`)[0].Value) / 1e6;
  const held = await memory();
  const began = Date.now();
  await load(gus, many, [[many[0][0], many.at(-1)![0]]]);
  const took = (Date.now() - began) / 1000;
  eq([(await getSpotifyState(gus)).plays?.count, (await shown(gus))[0], took < 30], [60_000, 6000, true], `60,000 plays in ${took.toFixed(1)} s`);
  const grown = (await memory()) - held;
  eq(grown < 60, true, `and the database has grown by ${grown.toFixed(0)} MB`);

  console.log(`\n${passed} passed, ${failed} failed`);
}

main()
  .catch((e) => { console.error(e); failed++; })
  .finally(async () => {
    await cleanup();
    spotify.close();
    await prisma.$disconnect();
    process.exit(failed ? 1 : 0);
  });
