/**
 * Who is suggested to a user (#243): artists they play a lot and don't follow, with a concert in their
 * countries; and Spotify's own list of whom they listen to most. Spotify is tests/fake-spotify.ts.
 *   DATABASE_URL=… npx tsx tests/hints.test.ts
 */
import './require-test-db';
import { serverToday } from '@/lib/concertDates';
import { dismissHint, getHints, LEAST_PLAYS, sawHints } from '@/lib/hints';
import { prisma } from '@/lib/prisma';
import { APP_KEYS, disconnect, setCollecting } from '@/lib/spotify/account';
import { readTop } from '@/lib/spotify/top';
import { followArtist, unfollowArtist } from '@/lib/userArtists';
import { connect } from './connect-spotify';
import { FAKE_APP, FakeSpotify, idOf } from './fake-spotify';

const P = '__test_hints_';
const DAY = 86_400;
const now = Math.floor(Date.now() / 1000);
const stamps = { createdAt: now, updatedAt: now };

const log = console.log;
console.log = (...line) => { if (!/^\[job/.test(String(line[0]))) log(...line); };
console.warn = () => {};

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function cleanup() {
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

async function main() {
  await cleanup();
  process.env.AUTH_SECRET = 'test-secret';
  await spotify.playAll();
  await prisma.setting.createMany({ data: APP_KEYS.map((key, i) => ({ key, value: [FAKE_APP.clientId, FAKE_APP.clientSecret][i], valueType: 'string', ...stamps })) });
  const [home, abroad] = await prisma.country.findMany({ take: 2, orderBy: { id: 'asc' } });
  const cities = await Promise.all([home, abroad].map(async (country) => {
    const normalized = await prisma.cityNormalized.create({ data: { normalizedCity: P, countryId: country.id, ...stamps } });
    return prisma.cityMapping.create({ data: { originalCity: P, countryId: country.id, cityNormalizedId: normalized.id, source: 'manual', ...stamps } });
  }));

  let shows = 0;
  /** An artist with concerts so many days from today. */
  const artist = async (name: string, days: number[], { away = false, delisted = false, spotifyId = null as string | null } = {}) => {
    const { id: artistId } = await prisma.artist.create({ data: { name: n(name), spotifyId, ...stamps } });
    for (const day of days) {
      const dateStart = serverToday() + day * DAY;
      const city = cities[away ? 1 : 0];
      await prisma.concert.create({
        data: {
          eventName: n(name), eventUrl: `https://example.org/${P}${++shows}`, dateStart, dateEnd: dateStart, venue: 'x', performers: '[]', ticketLinks: '[]',
          cityMappingId: city.id, countryId: city.countryId, delistedAt: delisted ? now : null, ...stamps, artists: { create: { artistId, isPrimary: true, ...stamps } },
        },
      });
    }
    return artistId;
  };
  let user = 0;
  const makeUser = async () => {
    const { id: userId } = await prisma.user.create({ data: { username: n(`u${++user}`), hashedPassword: 'x', ...stamps } });
    await prisma.userActiveCountry.create({ data: { userId, countryId: home.id, ...stamps } });
    return userId;
  };
  let played = 0;
  const play = (userId: number, name: string, times: number, { at = now - DAY, spotifyId = id(name) as string | null } = {}) =>
    prisma.spotifyPlay.createMany({ data: Array.from({ length: times }, () => ({ userId, playedAt: at - ++played, trackId: 'x', artistName: name.startsWith('Various') ? name : n(name), artistId: spotifyId, source: spotifyId ? 'api' : 'file' })) });
  const names = async (userId: number) => (await getHints(userId, now)).map((h) => h.name.slice(P.length));

  log('\nwho is played a lot');
  const ann = await makeUser();
  eq(await getHints(ann, now), [], 'without a play nobody is suggested');
  const loud = await artist('Loud', [30, 5, 9]);
  await artist('Rare', [5]);
  await artist('Old love', [5]);
  await artist('Abroad', [5], { away: true });
  await artist('Over', [-3]);
  await artist('Gone', [5], { delisted: true });
  await artist('Silent', []);
  const mine = await artist('Mine', [5]);
  await play(ann, 'Loud', LEAST_PLAYS);
  await play(ann, 'Rare', LEAST_PLAYS - 1);
  await play(ann, 'Old love', 50, { at: now - 366 * DAY });
  for (const name of ['Abroad', 'Over', 'Gone', 'Silent', 'Mine', 'Nobody we know']) await play(ann, name, 20);
  await followArtist(ann, { artistId: mine });
  const [hint, ...others] = await getHints(ann, now);
  eq([hint?.artistId, hint?.name, hint?.plays, hint?.concerts, hint?.isNew], [loud, n('Loud'), LEAST_PLAYS, 3, true], `${LEAST_PLAYS} plays in the last year, and 3 concerts in their country`);
  eq([hint?.next.dateStart, hint?.next.city, hint?.next.country], [serverToday() + 5 * DAY, P, home.name], 'the next concert, whatever the order they were stored in');
  eq(others, [], 'not: played less, or long ago, followed, without a concert, or with one that is abroad, over or gone');
  await prisma.userActiveCountry.deleteMany({ where: { userId: ann } });
  eq((await names(ann)).sort(), ['Abroad', 'Loud'], 'no countries chosen: all of them, as on the list');
  await prisma.userActiveCountry.create({ data: { userId: ann, countryId: home.id, ...stamps } });
  eq(await getHints(await makeUser(), now), [], "another user's plays are theirs");

  log('\nwho is who');
  const bob = await makeUser();
  await artist('Twin', [5], { spotifyId: 'somebody-else' });
  await play(bob, 'Twin', 30);
  await artist('Renamed', [5], { spotifyId: id('Its new name') });
  await play(bob, 'Its new name', 30);
  await artist('Bjork', [5]);
  await play(bob, 'Björk', LEAST_PLAYS - 4, { spotifyId: null });
  await play(bob, 'Björk', 4);
  await play(bob, 'Various Artists', 90, { spotifyId: null });
  eq((await getHints(bob, now)).map((h) => [h.name.slice(P.length), h.plays]), [['Renamed', 30], ['Bjork', LEAST_PLAYS]], 'the exact ID decides, else the name; plays from the file and from Spotify add up; no "Various Artists"');
  // The history file has names only: their other plays say who that is
  await play(bob, 'Twin', 200, { spotifyId: null });
  await play(bob, 'Its new name', 200, { spotifyId: null });
  eq((await getHints(bob, now)).map((h) => [h.name.slice(P.length), h.plays]), [['Renamed', 230], ['Bjork', LEAST_PLAYS]], "from the file: not somebody else's plays, and theirs whatever we call them");

  await play(bob, 'Bjork', 300, { spotifyId: null });
  await play(bob, 'Bjork', 1, { spotifyId: id('A namesake') }); // the file's plays go with those 4 all the same
  await prisma.artist.updateMany({ where: { name: n('Bjork') }, data: { spotifyId: id('Björk') } });
  eq((await getHints(bob, now)).map((h) => [h.name.slice(P.length), h.plays]), [['Bjork', LEAST_PLAYS + 300], ['Renamed', 230]], 'of two with one name the file means the one they play more');

  log("\nSpotify's own list");
  const cat = await makeUser();
  await artist('First', [5]);
  await artist('Second', [5]);
  await artist('Third', [5]);
  Object.assign(spotify.account('cat'), { top: [n('Second'), n('Unknown'), n('First')], topYear: [n('First'), n('Mine'), n('Third'), n('Second')] });
  await connect(cat, FAKE_APP, 'cat', 'https://x.example/', now);
  const asked = () => spotify.calls.filter((call) => call.startsWith('/v1/me/top')).length;
  /** Something happens while this one of the next requests for the lists is answered. */
  const atRequest = (left: number, what: () => Promise<unknown>) => {
    spotify.meanwhile = async (path) => { if (path === '/v1/me/top/artists' && --left === 0) { spotify.meanwhile = null; await what(); } };
  };
  const before = asked();
  await Promise.all([1, 2, 3].map(() => readTop(cat, now)));
  eq(asked() - before, 3, 'three processes at once: one of them asks, for the half year, the year and the 4 weeks');
  const stored = async () => (await prisma.spotifyTop.findMany({ where: { userId: cat }, orderBy: [{ place: 'asc' }, { name: 'asc' }] })).map((t) => `${t.place} ${t.name.slice(P.length)}`);
  eq(await stored(), ['1 First', '1 Second', '2 Mine', '2 Unknown', '3 Third'], 'all in one, each with their best place');
  eq((await getHints(cat, now)).map((h) => [h.name.slice(P.length), h.plays]), [['First', 0], ['Second', 0], ['Mine', 0], ['Third', 0]], "suggested without a single stored play, in Spotify's order");
  await play(cat, 'Loud', 500);
  await play(cat, 'Third', 3);
  eq((await getHints(cat, now)).map((h) => [h.name.slice(P.length), h.plays]).slice(2), [['Mine', 0], ['Third', 3], ['Loud', 500]], 'then those that only the plays know');
  await play(cat, 'First', 200, { spotifyId: null });
  await play(cat, 'First', 1, { spotifyId: 'a-namesake' });
  await prisma.artist.updateMany({ where: { name: n('First') }, data: { spotifyId: id('First') } });
  eq((await getHints(cat, now))[0].plays, 200, 'a top artist is who the file means, whatever namesake was played once');
  await readTop(cat, now + DAY - 1);
  eq(asked() - before, 3, 'not asked again for a day');
  Object.assign(spotify.account('cat'), { top: [n('Second')], topYear: null });
  spotify.account('cat').answers.library.push({ status: 429, retryAfter: 7200 });
  await readTop(cat, now + DAY);
  eq([(await stored()).length, (await prisma.spotifyAccount.findUniqueOrThrow({ where: { userId: cat } })).topNextAt], [5, now + DAY + 7200], 'no answer: the old list stays, and it is asked again when Spotify says');
  await readTop(cat, now + DAY + 7200);
  eq(await stored(), ['1 Second'], 'then the new one takes its place');
  // Long lists: the first 200, and the first 50 of the 4 weeks
  const many = (of: string, count: number) => Array.from({ length: count }, (_, i) => n(`${of} ${i + 1}`));
  Object.assign(spotify.account('cat'), { topMonth: many('Month', 60), top: [...many('Half', 119), n('Third')], topYear: [...many('Year', 149), n('Month 50'), n('Second'), ...many('Later', 99)] });
  const long = asked();
  atRequest(7, async () => void spotify.account('cat').answers.library.push({ status: 502 })); // the next one, the last
  await readTop(cat, now + 2 * DAY + 7200);
  eq([(await stored()).length, asked() - long], [1, 8], 'the last page gets no answer: nothing is stored, the old list stays');
  await readTop(cat, now + 2 * DAY + 7200 + 3600);
  const deep = await stored();
  const places = (name: string) => deep.filter((t) => t.endsWith(` ${name}`)).map((t) => Number(t.split(' ')[0]));
  eq([asked() - long, deep.length], [16, 50 + 120 + 149 + 1 + 49], 'an hour later: three pages of the half year (it has no more), four of the year, one of the 4 weeks');
  eq(['Third', 'Month 50', 'Second', 'Later 49', 'Later 50', 'Month 1', 'Month 49', 'Month 51'].map(places), [[120], [150], [151], [200], [], [201], [249], []], 'with their places, over the pages; whom only the 4 weeks know comes last');
  eq((await getHints(cat, now)).map((h) => h.name.slice(P.length)), ['Third', 'Second', 'Loud'], 'and they are suggested, however far down');
  // Somebody else of the same name, first in the 4 weeks for a play or two
  Object.assign(spotify.account('cat'), { topMonth: [n('Fírst')], top: [n('Second')], topYear: [n('Second'), n('Third'), n('First')] });
  await readTop(cat, now + 4 * DAY);
  eq([(await stored()).at(-1), (await getHints(cat, now)).map((h) => [h.name.slice(P.length), h.plays])], ['201 Fírst', [['Second', 0], ['Third', 3], ['First', 200], ['Loud', 500]]], 'a namesake of the last 4 weeks takes no plays of a top artist');
  Object.assign(spotify.account('cat'), { topMonth: [n('Fírst')], top: [n('Second')], topYear: null });
  await readTop(cat, now + 5 * DAY);
  await play(cat, 'First', 2);
  eq((await getHints(cat, now)).map((h) => [h.name.slice(P.length), h.plays]), [['Second', 0], ['Loud', 500], ['First', 202]], 'nor of one they have played more');
  await prisma.spotifyPlay.deleteMany({ where: { userId: cat, artistId: id('First') } });
  spotify.account('cat').topMonth = null;
  await readTop(cat, now + 6 * DAY);
  spotify.account('cat').scopes = 'user-read-recently-played';
  await readTop(cat, now + 7 * DAY);
  eq([await stored(), (await prisma.spotifyAccount.findUniqueOrThrow({ where: { userId: cat } })).topNextAt], [['1 Second'], now + 8 * DAY], 'not allowed: asked once a day');

  log('\nseen, not interested, unfollowed');
  await sawHints(ann, [loud, 2_000_000_000]);
  eq((await getHints(ann, now)).map((h) => h.isNew), [false], 'seen: still there, but no news (and an artist that is gone is no error)');
  await dismissHint(ann, loud, true);
  eq(await getHints(ann, now), [], 'not interested: not suggested again');
  await sawHints(ann, [loud]);
  eq(await getHints(ann, now), [], 'nor when another tab says it was seen');
  await dismissHint(ann, loud, false);
  eq((await getHints(ann, now)).map((h) => h.isNew), [false], 'taken back');
  await dismissHint(ann, 2_000_000_000, true);
  await followArtist(ann, { artistId: loud });
  eq(await getHints(ann, now), [], 'followed');
  await unfollowArtist(ann, loud);
  eq(await getHints(ann, now), [], 'and whom they unfollow is not suggested for being played');

  log('\nwithout Spotify');
  await setCollecting(cat, false, now);
  eq(await names(cat), ['Loud'], "they don't want to be listened to: Spotify's list is no source any more");
  const quiet = asked();
  await readTop(cat, now + 9 * DAY);
  eq(asked(), quiet, 'and is not asked for');
  await setCollecting(cat, true, now);
  spotify.account('cat').scopes = 'user-top-read';
  /** While the last request is answered: after it nothing is asked any more, only stored. */
  const atTheLast = (what: () => Promise<unknown>) => atRequest(3, what);
  atTheLast(() => connect(cat, FAKE_APP, 'cat-two', 'https://x.example/', now + 1));
  await readTop(cat, now + 10 * DAY);
  const second = await prisma.spotifyAccount.findUniqueOrThrow({ where: { userId: cat } });
  eq([second.connectedAt, second.topNextAt, await stored()], [now + 1, null, []], 'another account was connected while it was asked: the first one\'s list is not stored for it, and it is asked next');
  atTheLast(() => disconnect(cat, { plays: false }));
  await readTop(cat, now + 11 * DAY);
  eq([await prisma.spotifyAccount.count({ where: { userId: cat } }), await stored(), await names(cat)], [0, [], ['Loud']], 'disconnected while it was asked: nothing comes back, and the plays that stay still count');
  await sawHints(cat, [loud]);
  await connect(cat, FAKE_APP, 'cat', 'https://x.example/', now);
  await disconnect(cat, { plays: true });
  eq([await names(cat), await prisma.artistHint.count({ where: { userId: cat } })], [[], 0], 'everything deleted: no hints, and no word of whom they played');
}

main()
  .catch((e) => {
    console.error(e);
    failed++;
  })
  .finally(async () => {
    await cleanup();
    spotify.close();
    await prisma.$disconnect();
    log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
