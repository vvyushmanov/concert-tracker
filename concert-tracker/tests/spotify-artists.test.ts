/**
 * Artists from a user's Spotify (#179): the sources, who is who, following them, and the daily
 * comparison of the two lists. Spotify is tests/fake-spotify.ts.
 *   DATABASE_URL=… npx tsx tests/spotify-artists.test.ts
 */
import './require-test-db';
import { serverToday } from '@/lib/concertDates';
import { writePage } from '@/lib/ingest/page';
import { runsHere } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { APP_KEYS, disconnect, getSpotifyState, SCOPES } from '@/lib/spotify/account';
import { followFromSpotify, standing, type Write } from '@/lib/spotify/artists';
import { nextCollection } from '@/lib/spotify/collect';
import { compareFollows, setFollows } from '@/lib/spotify/follows';
import { readPlaylists, readSource } from '@/lib/spotify/sources';
import { accessToken } from '@/lib/spotify/token';
import { followArtist, setFavorite } from '@/lib/userArtists';
import { connect } from './connect-spotify';
import { FAKE_APP, FakeSpotify, idOf } from './fake-spotify';

const P = '__test_spartists_';
const DAY = 86_400;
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
  await prisma.jobRun.deleteMany({ where: { job: { in: ['spotify', 'metadata'] } } });
  await prisma.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.concert.deleteMany({ where: { eventUrl: { startsWith: `https://example.org/${P}` } } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: P } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: P } });
}

const spotify = new FakeSpotify();
const n = (name: string) => P + name;
const id = (name: string) => idOf(n(name));
const wanted = (...names: string[]) => names.map((name) => ({ id: id(name), name: n(name) }));

async function main() {
  const { runSpotify } = await import('@/lib/spotify/job');
  await cleanup();
  process.env.AUTH_SECRET = 'test-secret';
  await spotify.playAll();
  await prisma.setting.createMany({ data: APP_KEYS.map((key, i) => ({ key, value: [FAKE_APP.clientId, FAKE_APP.clientSecret][i], valueType: 'string', createdAt: now, updatedAt: now })) });

  const join = async (name: string, has: object = {}) => {
    const user = await prisma.user.create({ data: { username: n(name), hashedPassword: 'x', createdAt: now, updatedAt: now } });
    Object.assign(spotify.account(name), has);
    eq((await connect(user.id, FAKE_APP, name, 'https://x.example/', now)).kind, 'ok', `${name} connects`);
    await prisma.spotifyAccount.update({ where: { userId: user.id }, data: { collectPlays: false } });
    return user.id;
  };
  const make = (name: string, data: object = {}) => prisma.artist.create({ data: { name: n(name), createdAt: now, updatedAt: now, ...data } });
  const follows = async (userId: number) => (await prisma.userArtist.findMany({ where: { userId }, select: { artist: { select: { name: true } } }, orderBy: { artist: { name: 'asc' } } })).map((f) => f.artist.name.slice(P.length));
  const read = async (userId: number, source: string) => {
    const all: [string, number][] = [];
    let pages = 0;
    for (let cursor: string | null = null; ; ) {
      const answer = await readSource(userId, source, cursor);
      if (answer?.kind !== 'ok') return answer;
      all.push(...answer.value.items.map((a): [string, number] => [a.name.slice(P.length), a.count]));
      pages++;
      cursor = answer.value.next;
      if (cursor === null) return { pages, all };
    }
  };

  log('\none token for everybody who asks');
  const ann = await join('ann', {
    follows: Array.from({ length: 120 }, (_, i) => n(`f${i}`)), top: [n('One'), n('Two')],
    liked: [...Array(60).fill(n('Two')), n('One'), 'Various Artists'], albums: [n('One'), n('One'), n('Three')],
    playlists: [{ id: 'playlistplaylistplayli', name: 'Mine', songs: Array(130).fill(n('Four')) }],
  });
  const account = spotify.account('ann');
  account.rotates = true;
  const before = account.tokens;
  const tokens = await Promise.all([1, 2, 3].map(() => accessToken(ann, now)));
  eq([account.tokens - before, new Set(tokens.map((t) => t.kind === 'ok' && t.value)).size], [1, 1], 'three at once: one new token');
  eq((await accessToken(ann, now + 19 * 60)).kind, 'ok', 'kept for a while');
  eq(account.tokens - before, 1, 'without asking');
  eq([(await accessToken(ann, now + 21 * 60)).kind, account.tokens - before], ['ok', 2], 'and then a new one, with the refresh token that came with the last');
  const asked = account.tokens;
  eq([...(await Promise.all([accessToken(ann, now + 45 * 60), accessToken(ann, now + 45 * 60 - 5)])).map((t) => t.kind), account.tokens - asked], ['ok', 'ok', 1], 'one, too, for a round that began a little earlier');
  account.answers.token.push({ status: 500 });
  eq((await accessToken(ann, now + 70 * 60)).kind, 'retry', 'a failure is said');
  eq((await accessToken(ann, now + 70 * 60)).kind, 'ok', 'and not kept');

  log('\nthe sources');
  const followed = await read(ann, 'followed');
  eq(followed && 'pages' in followed && [followed.pages, followed.all.length, followed.all[119]], [3, 120, ['f119', 1]], 'everybody they follow, page by page');
  eq(await read(ann, 'top-half'), { pages: 1, all: [['One', 1], ['Two', 1]] }, 'their top artists');
  eq(await read(ann, 'liked'), { pages: 2, all: [['Two', 50], ['Two', 10], ['One', 1]] }, 'the first artist of each liked song, counted, without "Various Artists"');
  eq(await read(ann, 'albums'), { pages: 1, all: [['One', 2], ['Three', 1]] }, 'saved albums');
  eq(await readPlaylists(ann, 0), { kind: 'ok', value: { items: [{ id: 'playlistplaylistplayli', name: 'Mine', songs: 130 }], next: null, total: 1 } }, 'their playlists');
  eq(await read(ann, 'playlist-playlistplaylistplayli'), { pages: 2, all: [['Four', 100], ['Four', 30]] }, 'the songs of one');
  await prisma.spotifyPlay.createMany({ data: [1, 2, 3].map((i) => ({ userId: ann, playedAt: now - i, trackId: 'x', artistName: n(i < 3 ? 'Two' : 'One'), artistId: i === 1 ? null : id(i < 3 ? 'Two' : 'One'), source: 'api' })) });
  eq(await readSource(ann, 'plays', null), { kind: 'ok', value: { items: [{ id: id('Two'), name: n('Two'), image: null, count: 2 }, { id: id('One'), name: n('One'), image: null, count: 1 }], next: null, total: null } }, 'whom they listened to');
  eq([await readSource(ann, 'nonsense', null), await readSource(ann, 'liked', '-1')], [null, null], 'no such source');
  account.answers.library.push({ status: 429, retryAfter: 7 });
  eq(await readSource(ann, 'liked', '50'), { kind: 'retry', detail: 'HTTP 429', afterSeconds: 7 }, 'Spotify is busy');
  account.scopes = 'user-read-recently-played';
  eq(await readSource(ann, 'liked', null), { kind: 'refused', detail: 'HTTP 403 (Insufficient client scope)' }, 'a permission they never gave');
  eq((await prisma.spotifyAccount.findUniqueOrThrow({ where: { userId: ann } })).state, 'ok', 'is nothing the plays suffer from');
  account.scopes = SCOPES;

  log('\nwho is who');
  const country = await prisma.country.findFirstOrThrow();
  await prisma.userActiveCountry.create({ data: { userId: ann, countryId: country.id, createdAt: now, updatedAt: now } });
  const stamps = { createdAt: now, updatedAt: now };
  const city = await prisma.cityMapping.create({ data: { originalCity: P, source: 'manual', countryObj: { connect: { id: country.id } }, cityNormalized: { create: { normalizedCity: P, countryId: country.id, ...stamps } }, ...stamps } });
  const known = await make('Known', { spotifyId: id('Known') });
  const spelled = await make('Speled', { spotifyId: id('Spelled') });
  await make('Ghost', { spotifyId: id('another Ghost') });
  await make('Plain');
  await prisma.userArtist.create({ data: { userId: ann, artistId: known.id, createdAt: now, updatedAt: now } });
  {
    for (const [i, dateStart] of [serverToday() + DAY, serverToday() - DAY].entries()) {
      await prisma.concert.create({ data: { eventName: 'x', eventUrl: `https://example.org/${P}${i}`, dateStart, dateEnd: dateStart, venue: 'x', performers: '[]', ticketLinks: '[]', cityMappingId: city.id, countryId: country.id, createdAt: now, updatedAt: now, artists: { create: { artistId: spelled.id, isPrimary: true, createdAt: now } } } });
    }
  }
  eq((await standing(ann, wanted('Known', 'Spelled', 'Ghost', 'Plain', 'Nobody'))).map((s) => s.standing), ['following', 'new', 'namesake', 'new', 'new'], 'followed; another spelling; somebody else of that name; only the name; not here');
  eq((await standing(ann, wanted('Spelled')))[0].concerts, 1, 'the concerts to come in their countries');
  const elsewhere = await prisma.country.findFirstOrThrow({ where: { id: { not: country.id } } });
  await prisma.userActiveCountry.updateMany({ where: { userId: ann }, data: { countryId: elsewhere.id } });
  eq((await standing(ann, wanted('Spelled')))[0].concerts, 0, 'none in another country');
  await prisma.userActiveCountry.deleteMany({ where: { userId: ann } });
  eq((await standing(ann, wanted('Spelled')))[0].concerts, 1, 'who has chosen no country sees all of them');
  await prisma.userActiveCountry.create({ data: { userId: ann, countryId: country.id, createdAt: now, updatedAt: now } });

  await make('Weisskreuz', { spotifyId: id('another Weisskreuz') });
  eq((await standing(ann, wanted('Weißkreuz')))[0].standing, 'namesake', 'also when only the database takes the names for the same');
  eq((await followFromSpotify(ann, wanted('Weißkreuz'))).names, [], 'and nobody is followed for it');

  log('\nfollowing them');
  eq(await followFromSpotify(ann, [...wanted('Known', 'Spelled', 'Ghost', 'Plain', 'Nobody'), { id: '', name: n('Only A Name') }]), { names: [n('Speled'), n('Plain'), n('Nobody'), n('Only A Name')], created: 2 }, 'all but the namesake, and only once');
  eq(await follows(ann), ['Known', 'Nobody', 'Only A Name', 'Plain', 'Speled'], 'they are followed');
  const nobody = await prisma.artist.findUniqueOrThrow({ where: { name: n('Nobody') } });
  eq([nobody.spotifyId, nobody.spotifyIdSource, (await prisma.artist.findUniqueOrThrow({ where: { name: n('Plain') } })).spotifyId], [id('Nobody'), 'user', null], 'a new artist has the ID; one we had by name only does not get it');
  eq((await getSpotifyState(ann)).onlyFromSpotify, 4, 'four follows only from Spotify');
  await followArtist(ann, { name: n('Plain') });
  await setFavorite(ann, [nobody.id], true);
  eq((await getSpotifyState(ann)).onlyFromSpotify, 2, 'not the ones the user has touched since');

  log('\na long list (#248)');
  const member = async (name: string) => (await prisma.user.create({ data: { username: n(name), hashedPassword: 'x', createdAt: now, updatedAt: now } })).id;
  const bands = (from: number, to: number) => wanted(...Array.from({ length: to - from }, (_, i) => `long ${from + i}`));
  const eve = await member('eve');
  let transactions = 0;
  const counted: Write = (work) => { transactions++; return prisma.$transaction(work); };
  await make('long 3');
  eq([(await followFromSpotify(eve, bands(0, 250), counted)).created, transactions, (await follows(eve)).length], [249, 3, 250], 'is stored a hundred at a time, not one by one');
  transactions = 0;
  eq([await followFromSpotify(eve, bands(0, 250), counted), transactions], [{ names: [], created: 0 }, 3], 'who is followed already is not followed again');
  const twice = [{ id: id('Twin'), name: n('Twin') }, { id: id('other Twin'), name: n('Twin') }, { id: id('third Twin'), name: n('TWIN') }, { id: '', name: n('Twin') }, { id: id('Twin'), name: n('Twin, renamed') }];
  eq(await followFromSpotify(eve, [...twice, ...bands(250, 260)]), { names: [n('Twin'), ...bands(250, 260).map((a) => a.name)], created: 11 }, 'one name five times: the first of them');
  eq((await prisma.artist.findMany({ where: { name: { contains: 'Twin' } } })).map((a) => [a.name, a.spotifyId]), [[n('Twin'), id('Twin')]], 'is the artist we have now');
  const fine = [...bands(260, 280), { id: id('Fuß'), name: n('Fuß') }, { id: id('Fuss'), name: n('Fuss') }, ...bands(280, 300)];
  const both = await followFromSpotify(eve, fine);
  eq([both.created, both.names.length, both.names.includes(n('Fuß')), both.names.includes(n('Fuss'))], [41, 41, true, false], 'two new ones that only the database takes for one: the others do not suffer from it');
  const cut = [...bands(300, 420), { id: id('too long'), name: n('x'.repeat(255)) }, ...bands(420, 440)];
  eq([await followFromSpotify(eve, cut).then(() => 'done', (e) => e.code), (await follows(eve)).filter((name) => Number(name.slice(5)) >= 300).length], ['P2000', 120], 'one that cannot be stored: whoever came before it is followed');

  // Three users, somebody who follows by hand and a page of a crawl, all with the same new artists
  const crowd = bands(500, 560);
  const [fay, gil, hal] = [await member('fay'), await member('gil'), await member('hal')];
  const [a, b, c, page] = await Promise.all([
    followFromSpotify(fay, crowd), followFromSpotify(gil, [...crowd].reverse()), followFromSpotify(hal, crowd),
    writePage(crowd.map(({ name }, i) => ({
      event_url: `https://example.org/${P}${9_300_000 + i}.html`, event_name: name, date_start: '2027-05-20', date_end: '2027-05-20', venue: `Hall ${i}`,
      city: P, country: country.name, performers: [name, crowd[(i + 7) % 60].name], ticket_links: [],
    })), { observedAt: now, tag: '[job=ingest]' }),
    ...crowd.slice(0, 20).map(({ name }) => followArtist(eve, { name })),
  ]);
  eq([a, b, c].map((r) => r.names.length), [60, 60, 60], 'at the same moment as others who add the same artists: nobody is lost');
  eq([await prisma.artist.count({ where: { name: { in: crowd.map((x) => x.name) } } }), page.rejected, page.concerts_created], [60, [], 60], 'each is there once, and the page of the crawl is stored');

  log('\nevery day: from there to here');
  const bob = await join('bob', { follows: [n('Old')] });
  eq(await compareFollows(bob, now), null, 'both switches are off');
  await setFollows(bob, { pull: true }, now);
  eq([await nextCollection(), await compareFollows(bob, now)], [now, { pulled: [], created: 0, pushed: 0, trouble: null }], 'the first time nobody is followed: who is there is for the user to pick');
  const there = spotify.account('bob');
  there.follows.push(n('Newcomer'), n('Second'));
  eq(await compareFollows(bob, now + DAY - 1), null, 'once a day');
  eq((await runSpotify(now + DAY)).summary, 'follows of 1 compared', 'the round does it');
  while (runsHere('metadata').length > 0) await new Promise((r) => setTimeout(r, 20));
  eq((await prisma.jobRun.findMany({ where: { job: 'metadata' } })).map((r) => [r.scope, r.outcome]), [[`u${bob}`, 'DONE']], 'and has the new artists looked up');
  eq(await follows(bob), ['Newcomer', 'Second'], 'whom they follow since then');
  eq((await prisma.notification.findMany({ where: { userId: bob } })).map((m) => m.message), [`You follow 2 more artists here now, as on Spotify: ${n('Newcomer')}, ${n('Second')}.`], 'and they hear of it');
  await prisma.userArtist.deleteMany({ where: { userId: bob, artist: { name: n('Second') } } });
  await compareFollows(bob, now + 2 * DAY);
  eq(await follows(bob), ['Newcomer'], 'one they unfollowed here stays away');
  there.follows = there.follows.filter((name) => name !== n('Second'));
  await compareFollows(bob, now + 3 * DAY);
  there.follows.push(n('Second'));
  await compareFollows(bob, now + 4 * DAY);
  eq(await follows(bob), ['Newcomer', 'Second'], 'until they follow it anew over there');

  log('\nswitched off and on again');
  await setFollows(bob, { pull: false }, now + 4 * DAY);
  await setFollows(bob, { push: true }, now + 4 * DAY); // compared without the first switch
  there.follows.push(n('Meanwhile'));
  await compareFollows(bob, now + 4 * DAY);
  there.follows.push(n('Since then'));
  await setFollows(bob, { pull: true, push: false }, now + 4 * DAY);
  await compareFollows(bob, now + 4 * DAY);
  eq(await follows(bob), ['Newcomer', 'Second'], 'whom they followed there while it was off is for them to pick');
  await prisma.spotifyAccount.update({ where: { userId: bob }, data: { followsProblem: 'x', followsNextAt: now + 9 * DAY } });
  there.follows.push(n('Of the other account'));
  await connect(bob, FAKE_APP, 'bob', 'https://x.example/', now + 4 * DAY);
  eq((await getSpotifyState(bob)).account?.follows.problem, null, 'connected again, an old problem is gone');
  eq([(await compareFollows(bob, now + 4 * DAY))?.pulled, await follows(bob)], [[], ['Newcomer', 'Second']], 'compared at once, and again nobody is followed: it may be another account');
  there.follows.push(n('Third'));
  await compareFollows(bob, now + 5 * DAY);
  eq(await follows(bob), ['Newcomer', 'Second', 'Third'], 'from then on new ones are');
  await prisma.userArtist.deleteMany({ where: { userId: bob, artist: { name: n('Third') } } });

  log('\na list that breaks off');
  there.follows = Array.from({ length: 60 }, (_, i) => n(i < 58 ? `b${i}` : ['Newcomer', 'Second'][i - 58]));
  there.answers.library.push({ status: 200, body: { artists: { items: [], next: 'more', cursors: { after: 'x' } } } }, { status: 500 });
  eq((await compareFollows(bob, now + 6 * DAY))?.trouble, 'HTTP 500', 'is said');
  eq([(await follows(bob)).length, (await getSpotifyState(bob)).account?.follows], [2, { pull: true, push: false, checkedAt: now + 5 * DAY, problem: 'HTTP 500', toPush: 0 }], 'and changes nothing');
  there.follows = [n('Newcomer'), n('Second')];
  eq((await compareFollows(bob, now + 7 * DAY))?.pulled, [], 'nor does it make anybody new the next day');

  log('\nand from here to there');
  const cat = await join('cat', { follows: [n('Known')] });
  for (const name of ['Known', 'Speled', 'Plain']) await followArtist(cat, { name: n(name) });
  spotify.names.set(id('Spelled'), n('Speled'));
  await setFollows(cat, { push: true, pull: true }, now);
  eq(await compareFollows(cat, now), { pulled: [], created: 0, pushed: 1, trouble: null }, 'who has an ID and is not there yet');
  eq(spotify.account('cat').follows, [n('Known'), n('Speled')], 'is followed there');
  eq((await compareFollows(cat, now + DAY))?.pushed, 0, 'once');
  spotify.account('cat').follows = [];
  await compareFollows(cat, now + 2 * DAY);
  eq([spotify.account('cat').follows, (await follows(cat)).length], [[], 3], 'whom they unfollow there stays unfollowed there, and followed here');

  log('\ndisconnected while the lists are compared');
  const dan = await join('dan', { follows: [n('Known')] });
  await setFollows(dan, { pull: true, push: true }, now);
  await compareFollows(dan, now);
  spotify.account('dan').follows.push(n('Late'));
  spotify.meanwhile = (path) => (path === '/v1/me/following' ? disconnect(dan, { plays: true, follows: true }) : Promise.resolve());
  await compareFollows(dan, now + DAY);
  spotify.meanwhile = null;
  eq([await follows(dan), await prisma.spotifyFollow.count({ where: { userId: dan } }), await prisma.notification.count({ where: { userId: dan } })], [[], 0, 0], 'nothing of it comes back');

  log('\nthe connection has ended');
  await prisma.spotifyAccount.update({ where: { userId: bob }, data: { connectedAt: now + 8 * DAY } });
  spotify.account('bob').answers.token.push({ status: 400, body: { error: 'invalid_grant' } });
  const calls = spotify.calls.length;
  await prisma.notification.deleteMany({ where: { userId: bob } });
  await compareFollows(bob, now + 8 * DAY);
  eq([(await getSpotifyState(bob)).account?.trouble, (await prisma.notification.findMany({ where: { userId: bob } })).length], ['ended', 1], 'who only compares their lists hears of it');
  await compareFollows(bob, now + 9 * DAY);
  eq([spotify.calls.length - calls, await prisma.spotifyAccount.count({ where: { userId: bob, followsNextAt: { lte: now + 9 * DAY } } })], [1, 1], 'and it is not asked again');
  await prisma.spotifyAccount.update({ where: { userId: bob }, data: { state: 'ok' } }); // an admin saved the app's keys again
  spotify.account('bob').answers.token.push({ status: 400, body: { error: 'invalid_grant' } });
  await compareFollows(bob, now + 9 * DAY);
  eq(await prisma.notification.count({ where: { userId: bob } }), 1, 'nor told twice');
  await prisma.spotifyAccount.update({ where: { userId: bob }, data: { state: 'ok', followsNextAt: now + 9 * DAY } });
  eq((await compareFollows(bob, now + 9 * DAY))?.trouble, null, 'the right keys: it works again');
  await prisma.spotifyAccount.update({ where: { userId: bob }, data: { connectedAt: now + 10 * DAY } }); // so that a new token is asked for
  spotify.account('bob').answers.token.push({ status: 400, body: { error: 'invalid_grant' } });
  await compareFollows(bob, now + 10 * DAY);
  eq(await prisma.notification.count({ where: { userId: bob } }), 2, 'and when it really ends, they hear of that');
  await prisma.spotifyAccount.updateMany({ where: { userId: { not: bob } }, data: { followsNextAt: null } });
  eq(await nextCollection(), null, 'nor waited for');

  log('\ndelete everything');
  await disconnect(ann, { plays: true, follows: true });
  eq([await follows(ann), await prisma.spotifyPlay.count({ where: { userId: ann } })], [['Known', 'Nobody', 'Plain'], 0], 'only the follows nobody touched go with it');
  await disconnect(cat, { plays: false });
  eq([await prisma.spotifyFollow.count({ where: { userId: cat } }) > 0, (await follows(cat)).length], [true, 3], 'without it the memory of the comparison stays too');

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
