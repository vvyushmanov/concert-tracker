/**
 * The songs of a concert (#17) and its playlist on Spotify (#182): lib/setlists/store.ts,
 * lib/spotify/playlist.ts, concertSongs.ts. Spotify is tests/fake-spotify.ts, setlist.fm a server here.
 *   DATABASE_URL=… npx tsx tests/concert-playlist.test.ts
 */
import './require-test-db';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serverToday } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { checkSetlistsNow, SETLIST_KEY, setlists } from '@/lib/setlists/store';
import { APP_KEYS, disconnect, LASTS, SCOPES, sealToken } from '@/lib/spotify/account';
import { nextCollection, remindOfEnd } from '@/lib/spotify/collect';
import { getConcertSongs } from '@/lib/spotify/concertSongs';
import { getPlaylist, makePlaylist, pickTrack, refreshPlaylists } from '@/lib/spotify/playlist';
import { connect } from './connect-spotify';
import { FAKE_APP, FakeSpotify, idOf } from './fake-spotify';

const P = '__test_playlist_';
const DAY = 86_400;
const now = Math.floor(Date.now() / 1000);
const today = serverToday(now);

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
  await prisma.jobRun.deleteMany({ where: { job: 'spotify' } });
  await prisma.setting.deleteMany({ where: { key: { in: [...APP_KEYS, SETLIST_KEY] } } });
  await prisma.providerCooldown.deleteMany({ where: { provider: 'setlistfm' } });
  await prisma.spotifySong.deleteMany({});
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.concert.deleteMany({ where: { eventUrl: { startsWith: `https://example.org/${P}` } } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: P } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: P } });
}

const spotify = new FakeSpotify();
const n = (name: string) => P + name;
const hit = (i: number) => (i === 1 ? 'Live Wire' : `Hit ${i}`);
const track = (name: string, song: string) => idOf(`${n(name)}: ${song}`);

/** setlist.fm: shows by MBID, or how it answers instead. */
const shows = new Map<string, { daysAgo: number; songs: string[] }[]>();
let trouble: number | null = null;
let asked: string[] = [];
/** It answers after this. */
let slow: Promise<void> | null = null;
const setlistfm = createServer(async (req, res) => {
  const mbid = /^\/rest\/1\.0\/artist\/([^/]+)\/setlists/.exec(req.url!)?.[1] ?? '';
  asked.push(mbid);
  await slow;
  const send = (status: number, body: object) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (req.headers['x-api-key'] !== 'good') return send(403, { message: 'Forbidden' });
  if (trouble) return send(trouble, { message: 'no' });
  const theirs = shows.get(mbid);
  if (!theirs) return send(404, { code: 404, status: 'Not Found', message: 'not found' });
  const date = (daysAgo: number) => new Date((today - daysAgo * DAY) * 1000).toISOString().slice(0, 10).split('-').reverse().join('-');
  send(200, { setlist: theirs.map(({ daysAgo, songs }) => ({ eventDate: date(daysAgo), url: `https://www.setlist.fm/${mbid}-${daysAgo}.html`, venue: { city: { name: 'Riga', country: { name: 'Latvia' } } }, sets: { set: [{ song: songs.map((name) => ({ name })) }] } })) });
});

async function main() {
  const { runSpotify } = await import('@/lib/spotify/job');
  await cleanup();
  process.env.AUTH_SECRET = 'test-secret';
  process.env.SPOTIFY_ACCOUNTS_URL = process.env.SPOTIFY_API_URL = await spotify.listen();
  await new Promise<void>((resolve) => setlistfm.listen(0, 'localhost', resolve));
  process.env.SETLISTFM_API_URL = `http://localhost:${(setlistfm.address() as AddressInfo).port}`;
  const setting = (key: string, value: string) => prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value, valueType: 'string', createdAt: now, updatedAt: now } });
  for (const [i, key] of APP_KEYS.entries()) await setting(key, [FAKE_APP.clientId, FAKE_APP.clientSecret][i]);

  const user = await prisma.user.create({ data: { username: n('anna'), hashedPassword: 'x', createdAt: now, updatedAt: now } });
  const country = await prisma.country.findFirstOrThrow();
  const cityNormalized = await prisma.cityNormalized.create({ data: { normalizedCity: P, countryId: country.id, createdAt: now, updatedAt: now } });
  const city = await prisma.cityMapping.create({ data: { originalCity: P, cityNormalizedId: cityNormalized.id, countryId: country.id, source: 'manual', createdAt: now, updatedAt: now } });
  const artist = (name: string, on = true) => prisma.artist.create({ data: { name: n(name), mbid: `mbid-${name}`, spotifyId: on ? idOf(n(name)) : null, createdAt: now, updatedAt: now } });
  const [head, guest, silent, unknown] = [await artist('Head'), await artist('Guest'), await artist('Silent'), await artist('Unknown', false)];
  const follow = (artistId: number) => prisma.userArtist.create({ data: { userId: user.id, artistId, playcount: 1, createdAt: now, updatedAt: now } });
  await follow(head.id);
  const concert = async (what: string, day: number, artists: { id: number; name: string }[]) => (await prisma.concert.create({ data: {
    eventName: `${what} Fest`, eventUrl: `https://example.org/${P}${what}`, dateStart: today + day * DAY, dateEnd: today + day * DAY, venue: 'A Hall', performers: JSON.stringify(artists.map((a) => a.name)), ticketLinks: '[]',
    cityMappingId: city.id, countryId: country.id, createdAt: now, updatedAt: now,
    artists: { create: artists.map((a, i) => ({ artistId: a.id, isPrimary: i === 0, createdAt: now })) },
  } })).id;
  const soon = await concert('Soon', 10, [head, guest, silent, unknown]);

  console.log('\nWhich recording a song is');
  const found = (...names: string[]) => names.map((name, i) => ({ id: `t${i}`, name, artists: i === 9 ? ['other'] : ['me'] }));
  eq(pickTrack(found('Song - Live', 'Song (Remastered 2011)', 'SONG'), 'me', 'Song'), 't2', 'the one of that very name');
  eq(pickTrack(found('Song - Live at Wacken', 'Song - 2011 Remaster'), 'me', 'Song'), 't1', 'else one from a record, not from a stage');
  eq(pickTrack(found('Song (Live)'), 'me', 'Song'), 't0', 'a live one before none');
  eq(pickTrack(found('Don’t Stop'), 'me', "Don't stop"), 't0', 'another apostrophe is no other song');
  eq(pickTrack([{ id: 'x', name: 'Song', artists: ['other'] }], 'me', 'Song'), null, "somebody else's song of that name is not it");
  eq(pickTrack(found('Song for the Dead'), 'me', 'Song'), null, 'nor is a longer name');

  console.log('\nWithout setlist.fm and without Spotify');
  let songs = (await getConcertSongs(user.id, soon, true))!;
  eq([songs.setlists, songs.can, songs.followed, songs.all, songs.playlist], [[], 'connect', 1, 3, null], 'no setlists, and a playlist needs a connection');
  eq([asked.length, (await makePlaylist(user.id, soon, false, now)).kind], [0, 'ended'], 'nobody was asked');
  eq(await getConcertSongs(user.id, 0, true), null, 'a concert that is none');

  console.log('\nWhat they have played lately');
  shows.set('mbid-Head', [{ daysAgo: 3, songs: ['One', 'Two / Three', "Don't", 'Nowhere to Find'] }, { daysAgo: 8, songs: ['One', 'Two', 'Four', 'Five'] }]);
  await setting(SETLIST_KEY, 'bad');
  await getConcertSongs(user.id, soon, true);
  await getConcertSongs(user.id, soon, true);
  eq([asked.length, (await getConcertSongs(user.id, soon, false))!.due], [1, false], 'a wrong key is tried once, then there is a pause, and nothing to wait for');
  await setting(SETLIST_KEY, 'good');
  await checkSetlistsNow();
  songs = (await getConcertSongs(user.id, soon, false))!;
  eq([songs.setlists, songs.due, songs.can, asked.length], [[], true, 'connect', 1], 'without asking: there may be more, and the rest is there already');
  songs = (await getConcertSongs(user.id, soon, true))!;
  eq(songs.due, false, 'after asking there is no more');
  eq(songs.setlists.map((s) => [s.name, s.shows, s.lastSongs, s.lastAt, s.lastPlace, s.lastUrl]), [[n('Head'), 2, 4, today - 3 * DAY, 'Riga, Latvia', 'https://www.setlist.fm/mbid-Head-3.html']], 'a new key ends it; the followed one is there with their newest show');
  eq(songs.setlists[0].songs.map(([name, times]) => `${name} ${times}`), ['One 2', 'Two / Three 1', "Don't 1", 'Nowhere to Find 1', 'Two 1', 'Four 1', 'Five 1'], 'and how often each song was played');
  asked = [];
  await Promise.all([getConcertSongs(user.id, soon, true), getConcertSongs(user.id, soon, true)]);
  eq([asked, (await getConcertSongs(user.id, soon, false))!.due], [[], false], 'it is kept');
  await prisma.artistSetlist.update({ where: { artistId: head.id }, data: { nextAt: now - 60 } });
  songs = (await getConcertSongs(user.id, soon, false))!;
  eq([songs.setlists.length, songs.due, asked], [1, true, []], 'older than a week: it is shown, and may be out of date');
  await prisma.artistSetlist.update({ where: { artistId: head.id }, data: { nextAt: now + 7 * DAY } });
  // Somebody opens a concert of an artist nobody has looked up, and setlist.fm takes its time
  let answer = () => {};
  slow = new Promise<void>((resolve) => (answer = resolve));
  const other = setlists([guest.id], now);
  while (asked.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  const first = await Promise.race([setlists([head.id], now).then((known) => known.size), new Promise((resolve) => setTimeout(resolve, 2000, 'waited'))]);
  eq(first, 1, 'what is known does not wait for what somebody else asks for');
  answer();
  slow = null;
  await other;
  await prisma.artistSetlist.deleteMany({ where: { artistId: guest.id } });
  asked = [];
  trouble = 503;
  eq([(await setlists([head.id], now + 8 * DAY)).get(head.id)?.shows, asked.length], [2, 1], 'after a week it is asked for again; no answer: what was known stays');
  await setlists([head.id], now + 8 * DAY + 60);
  eq(asked.length, 1, 'and it is not asked for again at once');
  trouble = null;
  await prisma.artistSetlist.updateMany({ data: { nextAt: now + 7 * DAY } });
  await prisma.artist.update({ where: { id: head.id }, data: { mbid: null } });
  eq((await setlists([head.id], now)).size, 0, "an MBID that was somebody else's is taken away: their songs go with it");
  shows.set('mbid-Other', [{ daysAgo: 30, songs: ['Uno', 'Dos', 'Tres', 'Cuatro'] }]);
  await prisma.artist.update({ where: { id: head.id }, data: { mbid: 'mbid-Other' } });
  trouble = 503;
  eq((await setlists([head.id], now)).size, 0, 'with another one it is asked for at once, and without an answer nothing is known');
  trouble = null;
  eq((await setlists([head.id], now + 2 * 3600)).get(head.id)?.songs[0], ['Uno', 1], 'then the right ones are');
  await prisma.artist.update({ where: { id: head.id }, data: { mbid: 'mbid-Head' } });
  await setlists([head.id], now);
  asked = [];
  trouble = 503;
  await setlists([guest.id], now);
  await setlists([silent.id], now);
  await setlists([guest.id], now + 2 * 3600);
  const crossed = await setlists([silent.id], now + 2 * 3600);
  eq([asked.length, crossed.size, await prisma.providerCooldown.count({ where: { provider: 'setlistfm' } })], [3, 0, 1], 'three pages without an answer: a pause, not one more wait each');
  trouble = null;
  await checkSetlistsNow();

  console.log('\nThe playlist');
  const account = spotify.account('anna');
  account.scopes = SCOPES.split(' ').filter((scope) => !scope.startsWith('playlist-modify')).join(' ');
  await connect(user.id, FAKE_APP, 'anna', 'https://x.example/', now);
  await prisma.spotifyAccount.update({ where: { userId: user.id }, data: { collectPlays: false } });
  eq([(await getConcertSongs(user.id, soon, true))!.can, (await makePlaylist(user.id, soon, false, now)).kind], ['reconnect', 'reconnect'], 'an older connection may not make one');
  account.scopes = SCOPES;
  await connect(user.id, FAKE_APP, 'anna', 'https://x.example/', now + 1);
  await prisma.spotifyAccount.update({ where: { userId: user.id }, data: { collectPlays: false } });
  spotify.catalog = [
    ...['One - Live', 'One', 'Two', 'Three', 'Don’t', 'Four', 'Five'].map((song) => `${n('Head')}: ${song}`), `Somebody Like ${n('Head')}: Nowhere to Find`,
    ...Array.from({ length: 14 }, (_, i) => `${n('Guest')}: ${hit(i)}`), `${n('Guest')}: Hit 0 - Live`,
  ];
  account.answers.library.push({ status: 503 });
  eq([(await makePlaylist(user.id, soon, false, now)).kind, account.made.length], ['retry', 0], 'Spotify is out: no empty playlist is left behind');
  const both = await Promise.all([makePlaylist(user.id, soon, false, now), makePlaylist(user.id, soon, false, now)]);
  eq([both.map((made) => made.kind), account.made.length], [['ok', 'ok'], 1], 'two presses make one');
  const day = new Date((today + 10 * DAY) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  eq([account.made[0].name, account.made[0].public], [`Soon Fest, ${P} · ${day}`, false], 'a private one, named after the concert');
  eq(account.made[0].tracks, ['One', 'Two', 'Three', 'Don’t', 'Four', 'Five'].map((song) => track('Head', song)), 'the songs in order, two played as one are two, what Spotify has not is left out');
  let playlist = (await getPlaylist(user.id, soon))!;
  eq([playlist.songs, playlist.everybody, playlist.gone, playlist.problem, playlist.url], [6, false, false, null, `https://open.spotify.com/playlist/${account.made[0].id}`], 'the page knows it');

  const searches = () => spotify.calls.filter((call) => call.startsWith('/v1/search')).length;
  let before = searches();
  eq([(await makePlaylist(user.id, soon, false, now + 60)).kind, searches() - before, account.made.length], ['ok', 0, 1], 'nothing has changed: nothing is asked for');
  await makePlaylist(user.id, soon, true, now + 120);
  eq([account.made.length, account.made[0].tracks.length, searches() - before], [1, 16, 2], 'of everybody: the known songs, and ten of whom nobody has written a setlist; one has no songs there');
  eq(account.made[0].tracks.slice(6), Array.from({ length: 10 }, (_, i) => track('Guest', hit(i))), 'their best-known ones, without live versions');

  console.log('\nThe daily look');
  await makePlaylist(user.id, soon, false, now + 180);
  eq(account.made[0].tracks.length, 6, 'back to the followed ones');
  eq(await refreshPlaylists(user.id, now + 3600), { changed: 0, troubles: [] }, 'not due yet');
  eq(await nextCollection(), Math.min(now + 180 + DAY, (await prisma.spotifyAccount.findUniqueOrThrow({ where: { userId: user.id } })).followsNextAt ?? Infinity), 'the job wakes up for it');
  eq(await refreshPlaylists(user.id, now + 2 * DAY), { changed: 0, troubles: [] }, 'the same songs');
  await prisma.artistSetlist.update({ where: { artistId: head.id }, data: { songs: JSON.stringify([['Five', 1], ['One', 1]]), shows: 1, lastSongs: 2, nextAt: now + 90 * DAY } });
  before = spotify.calls.length;
  const second = await concert('Second', 40, [head]);
  const dueAt = async () => (await prisma.concertPlaylist.findMany({ where: { userId: user.id }, orderBy: { concertId: 'asc' } })).map((p) => p.nextAt! - now - 4 * DAY);
  await prisma.concertPlaylist.create({ data: { userId: user.id, concertId: second, spotifyId: 'x', everybody: false, nextAt: now + 4 * DAY, createdAt: now, updatedAt: now } });
  account.answers.library.push({ status: 503, retryAfter: 3600 });
  const out = await refreshPlaylists(user.id, now + 4 * DAY);
  eq([out.changed, out.troubles.length, (await getPlaylist(user.id, soon))!.problem, account.made[0].tracks.length, await dueAt()], [0, 1, 'HTTP 503', 6, [3601, 3600]], 'no answer: said, the songs stay, and both wait for as long as Spotify says');
  await prisma.concertPlaylist.updateMany({ where: { userId: user.id }, data: { nextAt: now + 4 * DAY } });
  await prisma.concertPlaylist.update({ where: { userId_concertId: { userId: user.id, concertId: soon } }, data: { nextAt: now + 4 * DAY - 1 } });
  account.answers.library.push({ status: 400 });
  await refreshPlaylists(user.id, now + 4 * DAY);
  eq(await dueAt(), [DAY, 1800], 'one that fails again waits for a day, and keeps nobody else from their turn');
  await prisma.concertPlaylist.update({ where: { userId_concertId: { userId: user.id, concertId: second } }, data: { nextAt: null } });
  await prisma.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  eq([(await runSpotify(now + 6 * DAY)).outcome, (await dueAt())[0]], ['DONE', DAY], 'without an app nobody looks at them, and that is no trouble');
  for (const [i, key] of APP_KEYS.entries()) await setting(key, [FAKE_APP.clientId, FAKE_APP.clientSecret][i]);
  const round = await runSpotify(now + 6 * DAY);
  playlist = (await getPlaylist(user.id, soon))!;
  eq([round.outcome, /1 playlist\(s\) changed/.test(round.summary ?? ''), account.made[0].tracks, playlist.problem, playlist.updatedAt], ['DONE', true, [track('Head', 'Five'), track('Head', 'One')], null, now + 6 * DAY], 'other songs: the playlist follows');
  account.made[0].gone = true;
  eq(await refreshPlaylists(user.id, now + 8 * DAY), { changed: 0, troubles: [] }, 'deleted on Spotify');
  eq([(await getPlaylist(user.id, soon))!.gone, account.made.length, (await refreshPlaylists(user.id, now + 9 * DAY)).changed], [true, 1, 0], 'it is not made again by itself');
  await makePlaylist(user.id, soon, false, now + 9 * DAY);
  eq([(await getPlaylist(user.id, soon))!.gone, account.made.length, account.made[1].tracks.length], [false, 2, 2], 'only when the user says so');

  await prisma.artistSetlist.updateMany({ data: { nextAt: now + 90 * DAY } });
  await prisma.concertPlaylist.update({ where: { userId_concertId: { userId: user.id, concertId: soon } }, data: { nextAt: now, basis: null } });
  let press: ReturnType<typeof makePlaylist> | null = null;
  spotify.meanwhile = async (path) => {
    if (press || !path.endsWith('/contains')) return;
    // Spotify takes its time for the daily look: whatever is not in line behind it is done by then
    press = makePlaylist(user.id, soon, true, now + 9 * DAY);
    await Promise.race([press, new Promise((resolve) => setTimeout(resolve, 1000))]);
  };
  await refreshPlaylists(user.id, now + 9 * DAY);
  spotify.meanwhile = null;
  const pressed = await press!;
  eq([pressed.kind, (await getPlaylist(user.id, soon))!.everybody, account.made[1].tracks.length], ['ok', true, 12], 'pressed during the daily look: what the user wants holds');
  const [mine, all] = await Promise.all([makePlaylist(user.id, soon, false, now + 9 * DAY), makePlaylist(user.id, soon, true, now + 9 * DAY)]);
  eq([mine.kind, all.kind, (await getPlaylist(user.id, soon))!.everybody], ['ok', 'ok', true], 'two different presses: the later one');

  console.log('\nOther concerts');
  const strangers = await concert('Strangers', 5, [guest, unknown]);
  songs = (await getConcertSongs(user.id, strangers, true))!;
  eq([songs.can, songs.followed, songs.all, songs.setlists.length], ['make', 0, 1, 0], 'nobody of the bill is followed');
  eq([(await makePlaylist(user.id, strangers, false, now)).kind, (await getPlaylist(user.id, strangers))!.everybody, account.made[2].tracks.length], ['ok', true, 10], 'then it is of all');
  const nowhere = await concert('Nowhere', 5, [unknown]);
  eq([(await getConcertSongs(user.id, nowhere, true))!.can, (await makePlaylist(user.id, nowhere, false, now)).kind], ['no', 'nobody'], 'nobody of the bill is on Spotify');
  const quiet = await concert('Quiet', 5, [silent]);
  eq([(await makePlaylist(user.id, quiet, false, now)).kind, await getPlaylist(user.id, quiet)], ['nothing', null], 'Spotify has no song of them');
  const past = await concert('Past', -5, [head]);
  asked = [];
  songs = (await getConcertSongs(user.id, past, true))!;
  eq([songs.can, songs.setlists, (await makePlaylist(user.id, past, false, now)).kind, asked], ['no', [], 'past', []], 'one that is over needs none');
  await prisma.concert.update({ where: { id: soon }, data: { dateStart: today - DAY, dateEnd: today - DAY } });
  await prisma.concertPlaylist.updateMany({ where: { userId: user.id }, data: { nextAt: now } });
  before = spotify.calls.length;
  await prisma.concertPlaylist.deleteMany({ where: { userId: user.id, concertId: { not: soon } } });
  await refreshPlaylists(user.id, now);
  eq([(await prisma.concertPlaylist.findFirstOrThrow({ where: { concertId: soon } })).nextAt, spotify.calls.length - before], [null, 0], 'after the concert nobody looks at the playlist any more');
  await prisma.concert.update({ where: { id: soon }, data: { dateStart: today + 30 * DAY, dateEnd: today + 30 * DAY } });
  await makePlaylist(user.id, soon, false, now);
  eq((await prisma.concertPlaylist.findFirstOrThrow({ where: { concertId: soon } })).nextAt, now + DAY, 'it was put off, and the user presses again: it is looked at again');

  const crowd = await Promise.all(Array.from({ length: 40 }, (_, i) => artist(`Crowd ${i}`)));
  spotify.catalog.push(...crowd.flatMap((a) => Array.from({ length: 6 }, (_, i) => `${a.name}: Hit ${i}`)));
  await prisma.artistSetlist.createMany({ data: crowd.map((a) => ({ artistId: a.id, mbid: a.mbid!, nextAt: now + DAY, songs: '[]' })) });
  await follow(crowd[39].id);
  const festival = await concert('Festival', 20, crowd);
  await makePlaylist(user.id, festival, true, now);
  const tracks = account.made.at(-1)!.tracks;
  eq([tracks.length, tracks.includes(track('Crowd 39', 'Hit 0')), tracks[0]], [100, true, track('Crowd 0', 'Hit 0')], 'a festival: a hundred songs, the followed ones among them');

  const nameless = await concert('', 25, [guest, silent]);
  await prisma.concert.update({ where: { id: nameless }, data: { eventName: '' } });
  await makePlaylist(user.id, nameless, false, now);
  eq(account.made.at(-1)!.name.startsWith(`${n('Guest')} · ${n('Silent')}, ${P} · `), true, 'a concert without a name: who plays');
  await prisma.concert.update({ where: { id: nameless }, data: { eventName: `${'x'.repeat(99)}🎸🎸` } });
  await prisma.concertPlaylist.deleteMany({ where: { concertId: nameless } });
  await makePlaylist(user.id, nameless, false, now);
  eq(account.made.at(-1)!.name, `${'x'.repeat(99)}🎸`, 'a long name is not cut in the middle of a character (#274)');

  console.log('\nThe end of the connection');
  await prisma.notification.deleteMany({ where: { userId: user.id } });
  await remindOfEnd(now + LASTS - DAY);
  const said = async () => (await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { id: 'asc' } })).map((m) => m.message);
  eq([(await said()).length, (await said())[0]?.startsWith('The connection to Spotify ends on ')], [1, true], 'who only has playlists is told a day before, too');
  account.refresh = null;
  await prisma.concertPlaylist.updateMany({ where: { userId: user.id, nextAt: { not: null } }, data: { nextAt: now } });
  await refreshPlaylists(user.id, now + 3 * DAY);
  eq([(await prisma.spotifyAccount.findUniqueOrThrow({ where: { userId: user.id } })).state, (await said()).length, await nextCollection()], ['ended', 2, null], 'when it is over they are told, and Spotify is not asked any more');
  eq((await getConcertSongs(user.id, festival, true))!.can, 'connect', 'and the page offers to connect');
  account.refresh = 'refresh:anna:99';
  await prisma.spotifyAccount.update({ where: { userId: user.id }, data: { state: 'ok', refreshToken: sealToken('refresh:anna:99') } });
  const due = () => prisma.concertPlaylist.updateMany({ where: { userId: user.id, concertId: festival }, data: { nextAt: now } });
  await due();
  await refreshPlaylists(user.id, now + 4 * DAY);
  account.refresh = null;
  await due();
  await refreshPlaylists(user.id, now + 5 * DAY);
  eq((await said()).length, 3, 'it worked in between, as after a wrong key of the app: the next end is news');

  await disconnect(user.id, { plays: true });
  eq(await prisma.concertPlaylist.count({ where: { userId: user.id } }), 0, 'whoever has everything deleted is forgotten here too');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    spotify.close();
    setlistfm.close();
    await prisma.$disconnect();
    log(`\n${passed} ok, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
