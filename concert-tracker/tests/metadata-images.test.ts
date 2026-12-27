/**
 * Integration test for the metadata job (lib/metadata/images.ts): which image an artist gets.
 * The providers are tests/fake-provider.ts. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/metadata-images.test.ts
 */
import './require-test-db';
import type { Prisma } from '@prisma/client';
import { ASK_AGAIN } from '@/lib/metadata/askAgain';
import { isSpotifyId } from '@/lib/metadata/images';
import { fetchMetadata } from '@/lib/metadata/job';
import { lookForImageAgain } from '@/lib/metadataJobs';
import { prisma } from '@/lib/prisma';
import { askForNewerPhotos } from '@/lib/spotify/photos';
import { FakeProvider, type Answer } from './fake-provider';

const P = '__test_mdimages_';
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
const OLD = NOW - 30 * DAY - 60;
const uuid = (n: number) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MBID = uuid(500);
const [ID, ID2] = ['3o2dn2O0FCVsWDFSh8qxgG', '1cvBhXDDg27LGvbC3SAzoK'];
const PHOTO = 'https://i.scdn.co/image/wide';
const PHOTO_OLD = 'https://i.scdn.co/image/old';
const FANART_URL = 'https://assets.fanart.tv/fanart/a.jpg';
const coverUrl = (release: number) => `https://archive.org/download/mbid-${uuid(release)}/mbid-${uuid(release)}-42_thumb500.jpg`;
const COVER_URL = coverUrl(1);
const mine: Prisma.ArtistWhereInput = { name: { startsWith: P } };

// -- canned providers --

const DOWN: Answer = { status: 503, text: '' };
const release = (n: number, date = '2020') => ({
  id: uuid(n), status: 'Official', date, 'cover-art-archive': { front: true },
  'release-group': { 'primary-type': 'Album', 'secondary-types': [] }, 'artist-credit': [{ name: 'x' }],
});
const releases = (...items: object[]): Answer => ({ json: { releases: items, 'release-count': items.length } });
const front = (yes = true): Answer => ({ json: { images: [{ id: 42, front: yes, thumbnails: { 500: 'x' } }] } });
const photo = (...urls: (string | null)[]): Answer => ({ json: { artists: urls.map((url) => url && { images: [{ url }, { url: `${url}-small` }] }) } });
const FANART_HAS: Answer = { json: { artistthumb: [{ url: FANART_URL, likes: '1' }] } };
const FANART_NONE: Answer = { json: {} };
const NO_PHOTO: Answer = { json: { artists: [{ images: [] }] } };
/** MusicBrainz's link. The search for links and the look at what it found have the same path: one answer does for both. */
const LINK = { resource: `https://open.spotify.com/artist/${ID}`, relations: [{ artist: { id: MBID } }] };
const TOKEN: Answer = { json: { access_token: 'token', expires_in: 3600 } };

type By = Answer | ((url: URL) => Answer | Promise<Answer>);
interface Providers { fanart?: By; releases?: By; archive?: By; token?: Answer; spotify?: By; url?: Answer }
const of = (by: By, url: URL) => (typeof by === 'function' ? by(url) : by);
/** By default fanart.tv has nothing, and there is one release with a front cover. */
function providers({ fanart = FANART_NONE, releases: list = releases(release(1)), archive = front(), token = TOKEN, spotify = DOWN, url = { json: { urls: [] } } }: Providers) {
  http.asked = [];
  http.answer = (u) => {
    if (u.hostname === 'webservice.fanart.tv') return of(fanart, u);
    if (u.hostname === 'archive.org') return of(archive, u);
    if (u.hostname === 'accounts.spotify.com') return token;
    if (u.hostname === 'api.spotify.com') return of(spotify, u);
    return u.pathname === '/ws/2/url' ? url : of(list, u);
  };
}
const count = (host: string) => http.asked.filter(({ url }) => url.hostname.includes(host)).length;

// -- the database --

const clearArtists = async () => {
  await prisma.userArtist.deleteMany({ where: { artist: mine } });
  await prisma.concert.deleteMany({ where: { eventUrl: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.artist.deleteMany({ where: mine });
  await prisma.providerCooldown.deleteMany({});
  await prisma.jobRun.deleteMany({ where: { job: 'metadata' } });
};
const clearKeys = () => prisma.setting.deleteMany({ where: { key: { in: KEYS } } });
const setKey = (key: string) => prisma.setting.upsert({ where: { key }, create: { key, value: 'k', valueType: 'string', createdAt: 1, updatedAt: 1 }, update: { value: 'k' } });
/** Which keys there are. */
async function keys(fanart = true, spotify = false) {
  await clearKeys();
  if (fanart) await setKey('FANART_API_KEY');
  if (spotify) for (const key of KEYS.slice(1)) await setKey(key);
}

let id = 0;
/** One artist with an MBID, whose Spotify link was looked for. */
async function seed(data: Partial<Prisma.ArtistCreateInput> = {}) {
  await clearArtists();
  id = (await prisma.artist.create({ data: { name: `${P}a`, mbid: MBID, spotifyCheckedAt: NOW, createdAt: 1, updatedAt: 1, ...data } })).id;
}
const row = () => prisma.artist.findUniqueOrThrow({ where: { id } });
/** [image, source, stamped] */
const state = async () => { const a = await row(); return [a.imageUrl, a.imageSource, a.imageCheckedAt !== null]; };
const run = () => fetchMetadata(mine, '[t]');
const paused = async () => (await prisma.providerCooldown.findMany({ orderBy: { provider: 'asc' } })).map((c) => c.provider);
/** Run and compare: the image, the outcome and who is paused. */
async function gives(with_: Providers, want: unknown[], what: string, outcome = 'DONE', pauses: string[] = []) {
  providers(with_);
  const r = await run();
  eq([await state(), r.outcome, await paused()], [want, outcome, pauses], what);
  return r;
}

const FANART = [FANART_URL, 'fanart', false];
const COVER = [COVER_URL, 'coverart', true];
const COVER_OPEN = [COVER_URL, 'coverart', false];
const SPOTIFY = [PHOTO, 'spotify', true];
const NOTHING = [null, null, true];
const UNKNOWN = [null, null, false];
const stored = (imageUrl: string, imageSource: string | null, imageCheckedAt: number | null = OLD) => ({ imageUrl, imageSource, imageCheckedAt });

// -- the cases --

async function sources() {
  title('which source');
  await keys();
  await seed();
  await gives({ fanart: FANART_HAS }, FANART, 'fanart.tv has one: taken');
  eq([count('musicbrainz'), count('archive')], [0, 0], 'and no other source is asked');
  await seed();
  await gives({}, COVER, 'fanart.tv has none: the front cover, and its "none" is stamped');
  await seed();
  await gives({ releases: releases() }, NOTHING, 'nobody has one: stamped');
  await gives({ fanart: FANART_HAS }, NOTHING, 'and stays so');
  eq(http.asked.length, 0, 'nobody is asked within the month');
  await seed({ mbid: null, mbidCheckedAt: NOW });
  await gives({ fanart: FANART_HAS }, UNKNOWN, 'no MBID: no image');
  eq(http.asked.length, 0, 'and no lookup by name');
  await seed();
  let indexes = 0;
  await gives({ releases: releases(release(1), release(2, '2001')), archive: () => front(indexes++ > 0) }, [coverUrl(2), 'coverart', true], "the best release's cover is missing: the next one's");

  title('no fanart.tv key');
  await keys(false);
  await seed();
  await gives({ fanart: FANART_HAS }, COVER_OPEN, 'the cover; fanart.tv has not answered');
  await gives({ fanart: FANART_HAS }, COVER_OPEN, 'still no key');
  eq(http.asked.length, 0, 'nobody could do better, so nobody is asked');
  await keys();
  await gives({ fanart: FANART_HAS }, FANART, 'the key is there: the next run replaces the cover');
  await keys(false);
  await seed();
  await gives({ releases: releases() }, NOTHING, 'no cover either: stamped');
  const left = (await row()).imageCheckedAt! + 30 * DAY - NOW;
  check(left > 80000 && left <= DAY + 60, `but for a day, not a month (${(left / 3600).toFixed(1)} h)`);
  await gives({}, NOTHING, 'and is not asked before');
  eq(http.asked.length, 0, 'nobody at all');
}

async function down() {
  title('a source that does not answer');
  await keys();
  await seed();
  let r = await gives({ releases: DOWN }, UNKNOWN, 'MusicBrainz down: no stamp', 'PARTIAL');
  check(r.error!.startsWith('MusicBrainz: 1 call(s) failed'), `(${r.error})`);
  await seed();
  let busy = 5;
  await gives({ releases: () => (busy-- > 0 ? { status: 503, text: '', headers: { 'Retry-After': '1' } } : releases(release(1))) }, COVER, 'MusicBrainz only busy: asked until it answers');
  await seed();
  await gives({ archive: DOWN }, UNKNOWN, 'archive.org down: no stamp', 'PARTIAL');

  const fanart: [string, Answer, string[]][] = [
    ['down', { status: 500, text: '' }, []],
    ['refusing', { status: 401, text: '' }, []],
    ['enough of us', { status: 429, text: '', headers: { 'Retry-After': '7200' } }, ['fanart']],
  ];
  for (const [what, answer, pauses] of fanart) {
    await seed();
    await gives({ fanart: answer, releases: releases() }, UNKNOWN, `fanart.tv ${what}, no cover: no stamp`, 'PARTIAL', pauses);
    await seed();
    await gives({ fanart: answer }, COVER_OPEN, `fanart.tv ${what}: the cover, and it is asked again`, 'PARTIAL', pauses);
  }
  await seed();
  await gives({ fanart: { status: 500, text: '' } }, COVER_OPEN, 'down once more', 'PARTIAL');
  await gives({ fanart: FANART_HAS }, FANART, 'the next run: fanart.tv replaces the cover');
  eq(count('musicbrainz'), 0, 'without asking for a cover');

  await seed();
  const archive = { status: 429, text: '', headers: { 'Retry-After': '3600' } };
  await gives({ archive }, UNKNOWN, 'a long Retry-After pauses only the archive', 'PARTIAL', ['coverartarchive']);
  await gives({}, UNKNOWN, 'the next run keeps to it: no stamp', 'PARTIAL', ['coverartarchive']);
  eq([count('fanart'), count('archive'), count('musicbrainz')], [1, 0, 0], 'fanart.tv is asked, the paused archive is not');
}

async function replacing() {
  title('a stored image');
  await keys();
  await seed(stored(COVER_URL, 'coverart'));
  await gives({ fanart: FANART_HAS }, FANART, 'a cover after a month: fanart.tv replaces it');
  await seed(stored(COVER_URL, 'coverart'));
  await gives({}, COVER, 'fanart.tv still has none: the cover stays');
  check((await row()).imageCheckedAt! >= NOW && count('musicbrainz') === 0, 'stamped again, not looked up again');
  await seed(stored(COVER_URL, 'coverart', NOW));
  await gives({ fanart: FANART_HAS }, COVER, 'a cover of this month stays');
  eq(http.asked.length, 0, 'nobody is asked');
  for (const source of ['fanart', null]) {
    await seed(stored('https://assets.fanart.tv/fanart/old.jpg', source));
    await gives({ fanart: FANART_HAS }, ['https://assets.fanart.tv/fanart/old.jpg', source, true], `a fanart.tv image (imageSource ${source}) is left alone`);
    eq(http.asked.length, 0, 'nobody is asked');
  }
}

async function spotify() {
  title("Spotify's photos");
  await keys(true, true);
  await seed({ spotifyId: ID });
  await gives({ spotify: photo(PHOTO) }, SPOTIFY, 'before a cover: the first, widest one');
  eq(count('musicbrainz'), 0, 'and no cover is looked for');
  await seed({ spotifyId: ID });
  await gives({ fanart: FANART_HAS, spotify: photo(PHOTO) }, FANART, 'after fanart.tv');
  eq(count('spotify'), 0, 'which leaves Spotify unasked');
  await seed({ spotifyId: ID });
  await gives({ spotify: NO_PHOTO }, COVER, 'none there: the cover');
  await seed({ spotifyId: ID });
  await gives({ spotify: photo(null) }, COVER, 'an artist Spotify does not have any more: the same');
  await seed();
  await gives({ spotify: photo(PHOTO) }, COVER, 'no ID: that is an answer');
  eq(count('spotify'), 0, 'not asked');
  await seed({ mbid: null, mbidCheckedAt: NOW, spotifyId: ID, spotifyIdSource: 'user' });
  await gives({ fanart: FANART_HAS, spotify: photo(PHOTO) }, SPOTIFY, 'an ID and no MBID');
  eq(count('fanart'), 0, 'only Spotify is asked');
  await seed({ spotifyId: ID, ...stored(COVER_URL, 'coverart') });
  await gives({ spotify: photo(PHOTO) }, SPOTIFY, 'replaces a cover');
  await keys(false, true);
  await seed({ spotifyId: ID });
  await gives({ spotify: photo(PHOTO) }, SPOTIFY, 'no fanart.tv key: the photo, and it is settled');

  title('a stored photo');
  await keys(true, true);
  const old = () => ({ spotifyId: ID, ...stored(PHOTO_OLD, 'spotify') });
  await seed({ ...old(), imageCheckedAt: NOW });
  await gives({ fanart: FANART_HAS, spotify: photo(PHOTO) }, [PHOTO_OLD, 'spotify', true], 'one of this month is left alone');
  eq(http.asked.length, 0, 'nobody is asked');
  await seed(old());
  await gives({ spotify: photo(PHOTO) }, [PHOTO_OLD, 'spotify', true], 'a month later: it stays');
  check(count('fanart') === 1 && count('spotify') === 0 && (await row()).imageCheckedAt! >= NOW, 'only fanart.tv is asked');
  await seed(old());
  await gives({ fanart: FANART_HAS, spotify: photo(PHOTO) }, FANART, 'which may have one now');

  title('somebody wants another image');
  const wanted = (url: string, source: string) => ({ spotifyId: ID, ...stored(url, source, ASK_AGAIN) });
  await seed(wanted(PHOTO_OLD, 'spotify'));
  await gives({ spotify: photo(PHOTO) }, SPOTIFY, "today's photo from Spotify");
  await gives({ spotify: photo(PHOTO_OLD) }, SPOTIFY, 'once');
  eq(http.asked.length, 0, 'nobody is asked a second time');
  await seed(wanted(PHOTO_OLD, 'spotify'));
  await gives({ spotify: NO_PHOTO }, COVER, 'the photo was taken down: the cover');
  await seed(wanted(PHOTO_OLD, 'spotify'));
  await gives({ spotify: NO_PHOTO, releases: releases() }, NOTHING, 'and without a cover none, not a dead address');
  await seed(wanted(PHOTO_OLD, 'spotify'));
  await gives({ spotify: NO_PHOTO, releases: DOWN }, [PHOTO_OLD, 'spotify', true], 'who has a cover is not known: nothing changes yet', 'PARTIAL');
  eq((await row()).imageCheckedAt, ASK_AGAIN, 'and the next run asks again');
  await gives({ spotify: photo(PHOTO) }, SPOTIFY, 'as it does here');
  await seed(wanted(COVER_URL, 'coverart'));
  await gives({ spotify: NO_PHOTO, releases: releases(release(2)) }, [coverUrl(2), 'coverart', true], 'the cover of a newer release');
  await seed(wanted('https://assets.fanart.tv/fanart/old.jpg', 'fanart'));
  await gives({ fanart: FANART_HAS }, FANART, 'the image fanart.tv puts first now');
  await seed(wanted('https://assets.fanart.tv/fanart/old.jpg', 'fanart'));
  await gives({ spotify: photo(PHOTO) }, SPOTIFY, "it has none any more: Spotify's");

  title("the button on the artist's page");
  const button = async (with_: Providers, waitMs?: number) => { providers(with_); return lookForImageAgain(id, waitMs); };
  await seed({ ...old(), imageCheckedAt: NOW });
  eq([await button({ spotify: photo(PHOTO) }), (await row()).imageUrl], [{ outcome: 'new', problem: null }, PHOTO], 'another one');
  eq(await button({ spotify: photo(PHOTO) }), { outcome: 'same', problem: null }, 'no other one');
  const refused = await button({ spotify: { status: 429, text: '', headers: { 'Retry-After': '7200' } } });
  check(refused?.outcome === 'unanswered' && !!refused.problem?.startsWith('Spotify: 1 call(s) failed'), `Spotify doesn't answer (${refused?.problem})`);
  eq([(await row()).imageUrl, (await row()).imageCheckedAt], [PHOTO, ASK_AGAIN], 'the photo stays, and the next run asks');
  await seed({ spotifyId: ID });
  eq(await button({ spotify: NO_PHOTO, releases: releases() }), { outcome: 'none', problem: null }, 'nobody has one');
  await seed({ spotifyCheckedAt: null });
  const cover = await button({ releases: (u) => (u.pathname.startsWith('/ws/2/release') ? DOWN : { json: { relations: [] } }) });
  check(cover?.outcome === 'unanswered' && !!cover.problem?.startsWith('MusicBrainz: 1 call(s) failed'), `MusicBrainz knows no link to Spotify, and then doesn't say which releases there are (${cover?.problem})`);
  await seed({ spotifyId: ID });
  let answer = () => {};
  const slow = new Promise<Answer>((resolve) => { answer = () => resolve(photo(PHOTO)); });
  eq(await button({ spotify: () => slow }, 50), { outcome: 'searching', problem: null }, 'it takes long');
  eq(await button({ spotify: () => slow }), { outcome: 'searching', problem: null }, 'pressed again');
  answer();
  for (let i = 0; i < 300 && (await row()).imageUrl === null; i++) await new Promise((r) => setTimeout(r, 10));
  eq((await row()).imageUrl, PHOTO, 'and is stored all the same');
  eq(await lookForImageAgain(999_999_999), null, 'no such artist');
  // The same run finds out more about the artist first
  const url = { json: { urls: [LINK] } };
  await seed({ mbid: null, spotifyIdSource: 'user', ...old(), imageCheckedAt: NOW });
  eq([await button({ url, spotify: photo(PHOTO) }), (await row()).mbid], [{ outcome: 'new', problem: null }, MBID], 'who gets an MBID by the way: Spotify is asked all the same');
  await seed({ spotifyCheckedAt: null, ...stored('https://assets.fanart.tv/fanart/old.jpg', 'fanart', NOW) });
  eq([await button({ url, fanart: FANART_HAS }), (await row()).spotifyId], [{ outcome: 'new', problem: null }, ID], 'or an ID on Spotify: so is fanart.tv');

  title('keys and IDs');
  await keys(true, true);
  await seed({ spotifyId: 'z'.repeat(22) });
  await gives({ spotify: photo(PHOTO) }, COVER, 'an ID that can not be one');
  eq(count('spotify'), 0, 'is not asked: it would spoil the answer for all others');
  eq(['7N42dgm5tFLK9N8MT7fHC7', '7N42dgm5tFLK9N8MT7fHC8', ID].map(isSpotifyId), [true, false, true], 'the largest one there is');
  await keys();
  await seed({ spotifyId: ID });
  await gives({ spotify: photo(PHOTO) }, COVER, 'no key: the cover, and it is settled');
  await setKey('SPOTIFY_CLIENT_SECRET');
  await seed({ spotifyId: ID });
  await gives({ spotify: photo(PHOTO) }, COVER, 'half a key is none');
  eq(count('spotify'), 0, 'not asked');
  await keys();
  await seed({ spotifyId: ID });
  await gives({ fanart: async () => { for (const key of KEYS.slice(1)) await setKey(key); return FANART_NONE; } }, COVER_OPEN,
    'a key saved while the run was at work: the next one asks');
  await keys();
  await seed(wanted(PHOTO_OLD, 'spotify'));
  await gives({ fanart: async () => { for (const key of KEYS.slice(1)) await setKey(key); return FANART_NONE; } }, [PHOTO_OLD, 'spotify', true], 'the same for somebody who wants another image');
  eq((await row()).imageCheckedAt, ASK_AGAIN, 'that is not forgotten');
  await gives({ spotify: photo(PHOTO) }, SPOTIFY, 'the next one asks');

  title('Spotify does not answer');
  await keys(true, true);
  const failures: [string, Providers, string[]][] = [
    ['down', { spotify: { status: 500, text: '' } }, []],
    ['enough of us', { spotify: { status: 429, text: '', headers: { 'Retry-After': '7200' } } }, ['spotify']],
    ['talking nonsense', { spotify: { json: { error: 'x' } } }, []],
    ['refusing', { spotify: { status: 403, text: '' } }, []],
    ['a wrong key', { token: { status: 400, json: { error: 'invalid_client' } }, spotify: photo(PHOTO) }, []],
  ];
  for (const [what, with_, pauses] of failures) {
    await seed({ spotifyId: ID });
    await gives(with_, COVER_OPEN, `${what}: the cover, and Spotify is asked again`, 'PARTIAL', pauses);
  }
  eq(count('api.spotify'), 0, 'with a wrong key nobody is asked for');
}

async function many() {
  title('many at once');
  await keys(false, true);
  await clearArtists();
  const ids = Array.from({ length: 120 }, (_, i) => String(i).padStart(22, '0'));
  await prisma.artist.createMany({ data: ids.map((spotifyId, i) => ({ name: `${P}${i}`, spotifyId, mbidCheckedAt: NOW, createdAt: 1, updatedAt: 1 })) });
  const asked: string[][] = [];
  providers({ spotify: (url) => { const batch = url.searchParams.get('ids')!.split(','); asked.push(batch); return photo(...batch.map((i) => (i.endsWith('7') ? null : `https://i.scdn.co/image/${i}`))); } });
  const r = await run();
  eq([asked.map((b) => b.length), asked.flat().sort().join() === ids.join()], [[50, 50, 20], true], '50 photos in one request, each asked once');
  const got = await prisma.artist.findMany({ where: mine, orderBy: { id: 'asc' }, select: { imageUrl: true } });
  eq(got.map((a) => a.imageUrl), ids.map((i) => (i.endsWith('7') ? null : `https://i.scdn.co/image/${i}`)), 'and each gets their own');
  eq(count('accounts.spotify'), 1, 'one access token for all');
  eq([r.outcome, r.summary?.endsWith('108 image(s) found, 12 without one')], ['DONE', true], 'the words of the result');
}

/** Each artist of a request counts (#206). */
async function quota() {
  title("Spotify's quota");
  await keys(true, true);
  await clearArtists();
  const spotifyId = (n: number) => String(n).padStart(22, '0');
  const names = ['rest', 'has-photo', 'soon', 'followed', 'followed-soon', 'has-fanart', 'newest'];
  await prisma.artist.createMany({
    data: names.map((name, n) => ({
      name: `${P}${name}`, mbid: uuid(600 + n), spotifyId: spotifyId(n), createdAt: 1, updatedAt: 1, ...(name === 'has-photo' && stored(PHOTO_OLD, 'spotify')),
    })),
  });
  const rows = new Map((await prisma.artist.findMany({ where: mine })).map((a) => [a.name.slice(P.length), a.id]));
  const user = await prisma.user.findFirstOrThrow();
  const { id: countryId } = await prisma.country.findFirstOrThrow();
  const stamp = { createdAt: 1, updatedAt: 1 };
  const { id: cityNormalizedId } = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}city`, countryId, ...stamp } });
  const { id: cityMappingId } = await prisma.cityMapping.create({ data: { originalCity: `${P}city`, countryId, cityNormalizedId, source: 'manual', ...stamp } });
  await prisma.userArtist.createMany({ data: ['followed', 'followed-soon', 'has-photo'].map((name) => ({ userId: user.id, artistId: rows.get(name)!, ...stamp })) });
  const concert = (name: string, day: number) => prisma.concert.create({
    data: {
      eventName: 'x', eventUrl: `${P}${name}`, dateStart: day, dateEnd: day, venue: 'x', performers: '[]', ticketLinks: '[]', cityMappingId, countryId, ...stamp,
      artists: { create: { artistId: rows.get(name)!, isPrimary: true, createdAt: 1 } },
    },
  });
  await concert('soon', NOW + 5 * DAY);
  await concert('followed-soon', NOW + 9 * DAY);
  await concert('rest', NOW - 9 * DAY);

  const asked: string[] = [];
  const say = (batch: string[]) => { asked.push(...batch.map((i) => names[Number(i)])); return photo(...batch.map((i) => (i === spotifyId(2) || i === spotifyId(6) ? null : PHOTO))); };
  const stop = new AbortController();
  providers({
    fanart: (url) => (url.pathname.includes(uuid(605)) ? FANART_HAS : FANART_NONE),
    spotify: (url) => say(url.searchParams.get('ids')!.split(',')),
    releases: () => { stop.abort(); return releases(); },
  });
  const r = await fetchMetadata(mine, '[t]', stop.signal);
  eq(asked, ['followed-soon', 'followed', 'soon', 'newest', 'rest'],
    "first who is followed, then who plays soon, then the newest; not who has a photo, or whom fanart.tv has one of");
  const images = async () => (await prisma.artist.findMany({ where: { ...mine, imageUrl: { not: null } }, orderBy: { id: 'asc' } })).map((a) => `${a.name.slice(P.length)} ${a.imageUrl === PHOTO ? 'new' : a.imageSource}`);
  eq([r.outcome, await images()], ['PARTIAL', ['rest new', 'has-photo spotify', 'followed new', 'followed-soon new', 'has-fanart fanart']], 'stopped at the first cover: every photo is stored');
  asked.length = 0;
  providers({ spotify: (url) => say(url.searchParams.get('ids')!.split(',')), releases: releases() });
  await run();
  eq(asked, ['soon', 'newest'], 'the next run asks only about those without');
  await askForNewerPhotos(prisma);
  await prisma.artist.update({ where: { id: rows.get('soon') }, data: { imageCheckedAt: null } });
  asked.length = 0;
  await run();
  eq(asked, ['soon', 'followed-soon', 'followed', 'has-photo', 'rest'], 'newer photos, if somebody wants them: after those without');
  asked.length = 0;
  await run();
  eq(asked, [], 'once');

  await seed({ spotifyId: ID });
  const used: Answer = { status: 429, json: { error: { status: 429, message: 'Too many requests', reason: 'QUOTA_EXCEEDED' } }, headers: { 'Retry-After': '80000' } };
  const over = await gives({ spotify: used }, COVER_OPEN, 'used up: the cover, and Spotify is asked again', 'PARTIAL', ['spotify']);
  const pause = await prisma.providerCooldown.findFirstOrThrow();
  check(pause.reason.endsWith('last: its quota is used up') && Math.abs(pause.nextAttemptAt - http.now / 1000 - 80000) < 10 && !!over.error?.includes('its quota is used up'), `and why (${pause.reason})`);

  // Of many artists it is no reason to run again soon, nor for an alert (#389)
  await prisma.artist.deleteMany({ where: mine });
  await prisma.artist.createMany({ data: [0, 1].map((n) => ({ name: `${P}many-${n}`, mbid: uuid(700 + n), spotifyId: spotifyId(n), mbidCheckedAt: NOW, spotifyCheckedAt: NOW, createdAt: 1, updatedAt: 1 })) });
  const nothing = { fanart: FANART_NONE, releases: releases() };
  await prisma.providerCooldown.deleteMany();
  providers({ ...nothing, spotify: used });
  const first = await run();
  eq([first.outcome, first.error, !!first.summary?.includes('its quota is used up')], ['DONE', null, true], 'used up in a run for many: it did what it could, and says so');
  const next = await run();
  eq([next.outcome, !!next.summary?.includes('lookup(s) skipped')], ['DONE', true], 'the same for a run that finds Spotify paused for that');
  eq(await prisma.artist.count({ where: { ...mine, imageCheckedAt: null } }), 2, 'and nobody is taken for one without a photo');
  await prisma.providerCooldown.updateMany({ data: { reason: '3 failure(s) in a row, last: HTTP 503 (server error)' } });
  eq((await run()).outcome, 'PARTIAL', 'paused because it is down: the work is not done');
}

async function changes() {
  title('an artist changes while the providers answer');
  await keys(true, true);
  await seed({ spotifyCheckedAt: null, imageCheckedAt: NOW });
  await gives({ url: { json: { urls: [LINK] } }, spotify: photo(PHOTO) }, SPOTIFY, 'who gets an ID is asked about again');
  eq((await row()).spotifyId, ID, 'the ID');

  const change = (data: Prisma.ArtistUpdateInput, answer: Answer) => async () => { await prisma.artist.update({ where: { id }, data }); return answer; };
  await seed();
  await gives({ fanart: change({ mbid: uuid(501) }, FANART_HAS) }, UNKNOWN, "the MBID was replaced meanwhile: the old one's image is not stored");
  await seed({ spotifyId: ID });
  await gives({ spotify: change({ spotifyId: ID2 }, photo(PHOTO)) }, UNKNOWN, 'the same for the Spotify ID');
  await seed({ spotifyId: ID });
  await gives({ fanart: change({ updatedAt: 2 }, FANART_NONE), spotify: NO_PHOTO }, COVER, 'something else of the row changed: the image is stored');
  await seed({ spotifyId: ID, ...stored(PHOTO_OLD, 'spotify') });
  await gives({ fanart: change({ imageCheckedAt: ASK_AGAIN }, FANART_NONE), spotify: photo(PHOTO) }, [PHOTO_OLD, 'spotify', true], 'an admin wants another image just then');
  eq((await row()).imageCheckedAt, ASK_AGAIN, 'that is not forgotten');
  await gives({ spotify: photo(PHOTO) }, SPOTIFY, 'the next run does it');
  await seed({ spotifyId: ID });
  await gives({ fanart: change({ imageCheckedAt: ASK_AGAIN }, FANART_NONE), spotify: photo(PHOTO) }, SPOTIFY, 'or one comes in that run: it is stored');
  eq((await row()).imageCheckedAt, ASK_AGAIN, 'and the wish stays');
}

let settings: Awaited<ReturnType<typeof prisma.setting.findMany>> = [];
async function main() {
  settings = await prisma.setting.findMany({ where: { key: { in: KEYS } } });
  for (const part of [sources, down, replacing, spotify, many, quota, changes]) await part();
}

const alive = setInterval(() => {}, 1000);
main()
  .catch((e) => { bad++; real.error(e); })
  .finally(async () => {
    await clearArtists();
    await clearKeys();
    if (settings.length > 0) await prisma.setting.createMany({ data: settings });
    await prisma.$disconnect();
    clearInterval(alive);
    real.log(`\n${passed} passed, ${bad} failed`);
    process.exit(bad ? 1 : 0);
  });
