/**
 * The providers asked about artists (lib/providers): MusicBrainz, fanart.tv, the Cover Art Archive
 * and Spotify's photos: which reply is an answer, and which a failure. No database, no network.
 *
 *   npx tsx tests/metadata-providers.test.ts
 */
import { isSpotifyId } from '@/lib/metadata/images';
import { frontCover } from '@/lib/providers/coverArt';
import { fanartImage } from '@/lib/providers/fanart';
import { found, isBusy, type Lookup } from '@/lib/providers/lookup';
import { artistsNamed, artistsOnSpotify, mbidByName, pickMatch, profileOf, releasesWithCover, spotifyIdOf, spotifyIdsOf, type Candidate } from '@/lib/providers/musicbrainz';
import { spotifyNames, spotifyPhotos } from '@/lib/providers/spotifyPhotos';
import { FakeProvider, type Answer } from './fake-provider';

for (const name of ['MUSICBRAINZ_URL', 'FANART_URL', 'ARCHIVE_ORG_URL', 'SPOTIFY_API_URL', 'SPOTIFY_ACCOUNTS_URL']) delete process.env[name];

let passed = 0;
let bad = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  g === w ? passed++ : bad++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};
const http = new FakeProvider();
console.warn = () => {};

/** Answers by address. */
const route = (answer: (url: URL) => Answer) => {
  http.answers('unreachable');
  http.answer = answer;
};
/** A result as its kind and, if found, its value. */
const short = <T>(r: Lookup<T>) => (r.kind === 'found' ? [r.kind, r.value] : [r.kind]);

const WHO = { tag: '[t]' };
const MBID_A = '39a31de6-763d-48b6-a45c-f7cfad58ffd8';
const MBID_B = '11111111-2222-3333-4444-555555555555';
const uuid = (n: number) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;

// -- MusicBrainz, by name ---------------------------------------------------------

const artist = (name: string, score: unknown = 100, id = MBID_A, aliases?: unknown[]) =>
  ({ id, name, score, ...(aliases && { aliases: aliases.map((alias) => ({ name: alias })) }) });
const artists = (...all: unknown[]): Answer => ({ json: { artists: all } });
const byName = (name: string, ...answers: Answer[]) => {
  http.answers(...answers);
  return mbidByName(name, true, WHO);
};

async function choices() {
  console.log('— MusicBrainz: everybody a name may mean, and who they are —');
  const aliases = [{ name: 'Okean Elzy', locale: 'en', type: 'Artist name', primary: true }, { name: 'Okean Elzi', locale: null, type: 'Search hint', primary: null }, { name: 'Иванов', locale: 'ru', type: 'Legal name', primary: true }];
  const read = [{ name: 'Okean Elzy', language: 'en' }, { name: 'Okean Elzi', language: null }, { name: 'Иванов', language: null }];
  http.answers(artists({ ...artist('Океан Ельзи'), aliases, area: { name: 'Ukraine' }, tags: [{ name: 'pop', count: 1 }, { name: 'rock', count: 9 }] }, { ...artist('Okean', 60, MBID_B), disambiguation: 'a DJ', area: { name: 'Kyiv' } }));
  eq(short(await artistsNamed('Okean "Elzy"', WHO)), ['found', [
    { id: MBID_A, name: 'Океан Ельзи', score: 100, aliases: read, about: 'rock, Ukraine' }, { id: MBID_B, name: 'Okean', score: 60, aliases: [], about: 'a DJ' },
  ]], 'with what tells them apart, and which of their names are theirs');
  eq(http.asked[0].url.searchParams.get('query'), 'artist:"Okean \\"Elzy\\"" OR alias:"Okean \\"Elzy\\""', 'by their name, and by any other one');
  http.answers(artists());
  eq(short(await artistsNamed('Sleep Tokn', WHO)), ['found', []], 'nobody is an answer, too');

  const homepage = (resource: string, ended = false) => ({ type: 'official homepage', ended, url: { resource } });
  http.answers({ json: { id: MBID_A, name: 'Океан Ельзи', disambiguation: '', area: null, aliases, genres: [{ name: 'rock', count: 2 }], relations: [homepage('https://old.example/', true), homepage('https://okean.example/'), { type: 'discogs', url: { resource: 'https://discogs.example/' } }] } });
  eq(short(await profileOf(MBID_A, WHO)), ['found', { name: 'Океан Ельзи', aliases: read, sites: ['https://okean.example/'], about: 'rock' }], 'one of them, with the site that is theirs today');
  eq(http.asked[0].url.searchParams.get('inc'), 'url-rels+genres+aliases', 'all of it in one request');
  http.answers({ json: { id: MBID_A, aliases: [], genres: [], relations: [] } });
  eq(short(await profileOf(MBID_A, WHO)), ['retryable'], 'without a name it is no answer');
}

async function names() {
  console.log('— MusicBrainz: which artist a name is —');
  const cases: [string, unknown[], unknown[], string?][] = [
    ['exact name, score 100', [artist('Sabaton')], ['found', MBID_A]],
    ['score sent as a string', [artist('Sabaton', '100')], ['found', MBID_A]],
    ['diacritics and spacing ignored', [artist('Motley Crue')], ['found', MBID_A], 'Mötley  Crüe'],
    ...[100, 95].map((score): [string, unknown[], unknown[], string] =>
      [`the name itself (score ${score}) before an alias (score 100)`, [artist('James Vader', 100, MBID_A, ['Vader']), artist('Vader', score, MBID_B)], ['found', MBID_B], 'Vader']),
    ...[['Maple’s Pet Dinosaur', "Maple's Pet Dinosaur"], ['Jay‐Z', 'Jay-Z'], ['“Weird” Band', '"Weird" Band']].map(([theirs, ours]): [string, unknown[], unknown[], string] =>
      [`typographic punctuation: ${theirs} is ${ours}`, [artist(theirs)], ['found', MBID_A], ours]),
    ['an apostrophe that is not there is another name', [artist('Maples Pet Dinosaur')], ['not_found'], "Maple's Pet Dinosaur"],
    ['matched on an alias', [artist('Vader (PL)', 100, MBID_A, ['Vader'])], ['found', MBID_A], 'Vader'],
    ['empty result', [], ['not_found']],
    ['a top hit with another name is not taken', [artist('Sabaton Tribute')], ['not_found']],
    ['same name below the score threshold', [artist('Sabaton', 70)], ['not_found']],
    ['two artists of that name at the top score', [artist('Sabaton'), artist('Sabaton', 100, MBID_B)], ['not_found']],
    ['same name, different scores: the higher wins', [artist('Sabaton'), artist('Sabaton', 95, MBID_B)], ['found', MBID_A]],
  ];
  for (const [what, all, want, name = 'Sabaton'] of cases) eq(short(await byName(name, artists(...all))), want, what);

  await byName('The "Weird" AC\\DC', artists());
  eq(http.asked[0].url.searchParams.get('query'), 'artist:"The \\"Weird\\" AC\\\\DC"', 'quotes and backslashes in a name do not end the phrase');

  const why = (name: string, candidates: Candidate[]) => {
    const r = pickMatch(name, candidates);
    return r.kind === 'not_found' ? r.detail : r.kind;
  };
  eq(why('Melinoe Band', [{ id: 'x', name: 'Melinoe', score: 97, aliases: [], about: null }]).includes("closest: 'Melinoe' (score 97)"), true, 'why there was no match: names the near miss');
  eq(why('Melinoe', []).includes('closest'), false, 'nothing found, nothing named');

  console.log('— MusicBrainz: what is no answer —');
  const good = artists(artist('Sabaton'));
  eq([(await byName('Sabaton', { status: 503, text: '<html>Service Unavailable</html>' })).kind, http.asked.length], ['retryable', 3], '503 every time: asked 3 times in all');
  eq((await byName('Sabaton', { status: 503, text: '' }, good)).kind, 'found', '503, then a good reply');
  const long = await byName('Sabaton', { status: 429, text: '', headers: { 'Retry-After': '120' } });
  eq([long.kind, long.kind === 'retryable' && long.retryAfter, http.asked.length], ['retryable', 120, 1], '429 with a long Retry-After: kept, and not asked again');
  eq([(await byName('Sabaton', { status: 429, text: '', headers: { 'Retry-After': '5' } }, good)).kind, http.waits.some((s) => s >= 5)], ['found', true], '429 with a short Retry-After: waited out');
  const broken: [string, Answer][] = [
    ['no connection', 'unreachable'],
    ['200 with HTML', { text: '<html>maintenance</html>' }],
    ['200 [] (not an object)', { json: [] }],
    ["200 without an 'artists' list", { json: { count: 0 } }],
    ['a candidate without an id', artists({ name: 'Sabaton', score: 100 })],
    ['a candidate without a score', artists(artist('Sabaton', null))],
    ['an alias without a text name', artists(artist('Other Band', 100, MBID_A, [42]))],
  ];
  for (const [what, answer] of broken) eq((await byName('Sabaton', answer)).kind, 'retryable', what);

  console.log('— MusicBrainz sheds load —');
  const refused: Answer = { status: 503, json: { error: 'The MusicBrainz web server is currently busy. Please try again later.' }, headers: { 'Retry-After': '1', 'X-RateLimit-Zone': 'global' } };
  const seven = Array<Answer>(7).fill(refused);
  eq([(await byName('Sabaton', ...seven, good)).kind, Math.max(...http.waits) <= 4], ['found', true], 'refused seven times, answered the eighth, within 4 s each');
  const always = await byName('Sabaton', refused);
  eq([always.kind, isBusy(always), http.asked.length], ['retryable', true, 8], 'refused every time: gives up after 8');
  eq((await byName('Sabaton', refused, refused, 'unreachable', refused, 'unreachable', good)).kind, 'found', 'other failures between the refusals');
  const gone = await byName('Sabaton', refused, refused, 'unreachable');
  eq([gone.kind, isBusy(gone), http.asked.length], ['retryable', false, 5], 'three other failures end it, whatever came before');
  await byName('Sabaton', { status: 503, text: '' });
  eq(http.asked.length, 3, 'a 503 without Retry-After: 3 tries');
}

// -- MusicBrainz, links to Spotify ------------------------------------------------

const ON = 'https://open.spotify.com/artist/';
const ID = '3o2dn2O0FCVsWDFSh8qxgG';
const OTHER = '2ye2Wgw4gimLv2eAKyk1NB';
const THIRD = '1RjqzLiwBuxo0ppHMRK3NK';
const links = (urls: string[], ended: string[] = []): Answer =>
  ({ json: { relations: urls.map((resource) => ({ type: 'free streaming', ended: ended.includes(resource), url: { resource } })) } });

/** MusicBrainz's `url`, for {MBID: [Spotify ID, ...]}: the search, and the look at what it found. */
const linked = (ids: Record<string, string[]>, ended: string[] = []) => (url: URL): Answer => {
  const all = Object.entries(ids).flatMap(([mbid, them]) => them.map((id) => ({ mbid, id })));
  if (url.searchParams.has('query')) {
    return { json: { urls: all.map(({ mbid, id }) => ({ resource: ON + id, 'relation-list': [{ relations: [{ artist: { id: mbid } }] }] })) } };
  }
  const asked = url.searchParams.getAll('resource');
  const urls = all.filter(({ id }) => asked.includes(ON + id)).map(({ mbid, id }) => ({ resource: ON + id, relations: [{ ended: ended.includes(id), artist: { id: mbid } }] }));
  if (urls.length === 0) return { status: 404, json: { error: 'Not Found' } };
  return { json: urls.length === 1 ? urls[0] : { urls } };
};

async function onSpotify() {
  console.log('— MusicBrainz: the links of an artist —');
  const cases: [string, Answer, unknown[]][] = [
    ['among others', links(['https://www.sabaton.net/', ON + ID]), ['found', ID]],
    ['with a language in it', links([`https://open.spotify.com/intl-de/artist/${ID}`]), ['found', ID]],
    ['the first of two', links([ON + ID, ON + OTHER]), ['found', ID]],
    ['one that has ended is no link', links([ON + OTHER, ON + ID], [ON + OTHER]), ['found', ID]],
    ['an album is no artist', links([`https://open.spotify.com/album/${ID}`]), ['not_found']],
    ['no links', links([]), ['not_found']],
    ['an MBID MusicBrainz does not have', { status: 404, json: { error: 'Not Found' } }, ['not_found']],
    ['a reply without links is a failure, not "none"', { json: { name: 'X' } }, ['retryable']],
  ];
  for (const [what, answer, want] of cases) {
    http.answers(answer);
    eq(short(await spotifyIdOf(MBID_A, WHO)), want, what);
  }

  console.log('— MusicBrainz: the links of many at once —');
  const many = async (answer: (url: URL) => Answer, mbids = [uuid(0), uuid(6)]) => {
    route(answer);
    const r = await spotifyIdsOf(mbids, WHO);
    return r.kind === 'found' ? [...r.value] : r.kind;
  };
  eq(await many(linked({ [uuid(6)]: [OTHER, THIRD], [uuid(0)]: [ID] }, [OTHER, ID])), [[uuid(6), THIRD]], 'of two, the one that is still good; one that has ended is none');
  eq([await many(linked({ [uuid(0)]: [ID] })), http.asked.length], [[[uuid(0), ID]], 2], 'one link comes alone, without a list');
  eq([await many(linked({})), http.asked.length], [[], 1], 'no links: none, in one request');
  const both = linked({ [uuid(0)]: [ID], [uuid(6)]: [ID] });
  eq(await many(() => ({ status: 500, text: '' })), 'retryable', 'no answer to the search: a failure, not "none"');
  eq(await many((url) => (url.searchParams.has('query') ? both(url) : { status: 500, text: '' })), 'retryable', 'nor to whether a link is good');

  const owners = async (answer: (url: URL) => Answer) => {
    route(answer);
    const r = await artistsOnSpotify([ID, OTHER], WHO);
    return r.kind === 'found' ? [...r.value] : r.kind;
  };
  eq(await owners(linked({ [uuid(1)]: [ID], [uuid(2)]: [OTHER] }, [OTHER])), [[ID, [uuid(1)]]], 'whose an ID is: a link that has ended does not count');
  eq(await owners(linked({})), [], 'MusicBrainz knows none of them: nobody');
  eq(await owners(() => ({ status: 500, text: '' })), 'retryable', 'no answer is a failure, not "nobody"');
}

// -- MusicBrainz, releases --------------------------------------------------------

const release = (n: number, { front = true, kind = 'Album', secondary = [] as string[], date = '2020', status = 'Official', credits = 1 } = {}) => ({
  id: uuid(n), status, date,
  'cover-art-archive': { front, artwork: front },
  'release-group': { 'primary-type': kind, 'secondary-types': secondary },
  'artist-credit': Array.from({ length: credits }, (_, i) => ({ name: `artist ${i}` })),
});
const page = (items: unknown[], count = items.length): Answer => ({ json: { releases: items, 'release-count': count } });
const covers = async (...answers: Answer[]) => {
  http.answers(...answers);
  return short(await releasesWithCover(uuid(999), WHO));
};
const offsets = () => http.asked.map((a) => Number(a.url.searchParams.get('offset')));

async function releases() {
  console.log('— MusicBrainz: releases with a cover —');
  eq(await covers(page([release(1, { date: '2015' }), release(2, { date: '2021' }), release(3, { front: false, date: '2025' })])), ['found', [uuid(2), uuid(1)]], 'newest first, only those with a front cover');
  const query = http.asked[0].url;
  eq([query.searchParams.get('artist'), query.searchParams.get('inc'), query.search.includes('inc=release-groups+artist-credits')], [uuid(999), 'release-groups artist-credits', true], 'asked by the artist MBID, "inc" with a space');
  const cases: [string, unknown[], unknown[]][] = [
    ['studio album, then EP, then single', [release(1, { kind: 'Single', date: '2025' }), release(2, { kind: 'EP', date: '2024' }), release(3, { secondary: ['Compilation'], date: '2026' }), release(4, { date: '1999' })], ['found', [uuid(4), uuid(2), uuid(1)]]],
    ['their own single before a split album', [release(1, { credits: 2, date: '2025' }), release(2, { kind: 'Single', date: '2001' })], ['found', [uuid(2), uuid(1)]]],
    ['an official release before a bootleg', [release(1, { status: 'Bootleg', date: '2025' }), release(2, { date: '2001' })], ['found', [uuid(2), uuid(1)]]],
    ['no releases', [], ['not_found']],
    ['releases, none with a front cover', [release(1, { front: false })], ['not_found']],
  ];
  for (const [what, items, want] of cases) eq(await covers(page(items)), want, what);

  eq([await covers(page([release(1, { front: false })], 2), page([release(2)], 2)), offsets()], [['found', [uuid(2)]], [0, 1]], 'the cover is on page 2');
  eq(await covers(page([release(1, { kind: 'Single', date: '1990' })], 2), page([release(2)], 2)), ['found', [uuid(2), uuid(1)]], 'a better cover on page 2 wins');
  const eight = [1, 2, 3, 4, 5, 6, 7, 8];
  eq([(await covers(...eight.map((n) => page([release(n)], 900))))[0], http.asked.length], ['found', 5], 'at most 5 pages once there is a cover');
  const seven = eight.slice(0, 7);
  eq([await covers(...seven.map((n) => page([release(n, { front: false })], 7))), http.asked.length], [['not_found'], 7], '"none" only after every page');
  eq(await covers(...seven.map((n) => page([release(n, { front: n === 7 })], 7))), ['found', [uuid(7)]], 'the only cover is on page 7');
  eq(await covers(page([release(1, { front: false })], 2), { status: 503, text: '' }), ['retryable'], 'page 2 fails: not a "no cover"');
  eq(await covers(page([release(1, { front: false })], 5), page([], 5)), ['retryable'], 'an empty page before the last');
  eq(await covers({ status: 404, json: { error: 'Not Found', help: 'x' } }), ['not_found'], "MusicBrainz's own 404: no such artist");
  eq(await covers({ status: 404, text: '<html>404</html>' }), ['config_error'], 'a bare 404 page is not an answer');
  const broken: [string, unknown][] = [
    ['no list', { releases: null, 'release-count': 0 }],
    ['no count', { releases: [] }],
    ['a release without a valid id', { releases: [{ id: 'x' }], 'release-count': 1 }],
    ['a release without the cover flag', { releases: [{ id: uuid(1) }], 'release-count': 1 }],
  ];
  for (const [what, json] of broken) eq(await covers({ json }), ['retryable'], what);
}

// -- fanart.tv --------------------------------------------------------------------

const fanart = async (answer: Answer) => {
  http.answers(answer);
  return fanartImage(MBID_A, 'key', WHO);
};

async function fanartTv() {
  console.log('— fanart.tv —');
  const image = (url: string, what: string) => ['found', { url, what }];
  const thumbs = { artistthumb: [{ url: 'https://a/1.jpg', likes: '1' }, { url: 'https://a/2.jpg', likes: '7' }] };
  const albums = { albums: { x: { albumcover: [{ url: 'https://c/1.jpg', id: '3' }] }, y: { albumcover: [{ url: 'https://c/2.jpg', id: '9' }] } } };
  const cases: [string, Answer, unknown[]][] = [
    ['the most liked photo', { json: thumbs }, image('https://a/2.jpg', 'artistthumb')],
    ['no artist image: the newest album cover', { json: albums }, image('https://c/2.jpg', 'albumcover')],
    ['{} for an unknown MBID', { json: {} }, ['not_found']],
    ['an entry without image lists', { json: { name: 'Sabaton', mbid_id: MBID_A } }, ['not_found']],
    ["404 with fanart.tv's not-found body", { status: 404, json: { status: 'error', 'error message': 'Not found' } }, ['not_found']],
    ['a bare 404 page', { status: 404, text: '<html>404</html>' }, ['retryable']],
    ['200 with an error body', { json: { status: 'error', 'error message': 'Something broke' } }, ['retryable']],
    ['429', { status: 429, text: '' }, ['retryable']],
    ['500', { status: 500, text: '' }, ['retryable']],
    ['no connection', 'unreachable', ['retryable']],
    ['not JSON', { text: 'not json' }, ['retryable']],
    ['artistthumb is not a list', { json: { artistthumb: 'https://a/1.jpg' } }, ['retryable']],
    ['an image without an address', { json: { artistthumb: [{ likes: '3' }] } }, ['retryable']],
    ['an object that is no entry: not "no image"', { json: { message: 'temporarily unavailable' } }, ['retryable']],
  ];
  for (const [what, answer, want] of cases) eq(short(await fanart(answer)), want, what);
  eq([(await fanart({ status: 401, json: { status: 'error', 'error message': 'Invalid API key' } })).kind, http.asked.length], ['config_error', 1], 'a refused key is not asked again');
}

// -- Cover Art Archive ------------------------------------------------------------

const ITEM = `mbid-${uuid(1)}`;
const picture = (id: unknown, front = true, sizes = ['250', '500', '1200']) => ({ id, front, thumbnails: Object.fromEntries(sizes.map((s) => [s, 'https://x'])) });
const index = (...images: unknown[]): Answer => ({ json: { images, release: 'x' } });
const archive = async (download: Answer, metadata?: Answer) => {
  route((url) => (url.pathname.startsWith('/metadata/') ? metadata ?? 'unreachable' : download));
  return frontCover(uuid(1), WHO);
};

async function coverArt() {
  console.log('— Cover Art Archive —');
  eq(short(await archive(index(picture(7, false), picture(42)))), ['found', { url: `https://archive.org/download/${ITEM}/${ITEM}-42_thumb500.jpg`, what: 'frontcover' }], 'the front image, straight from archive.org');
  eq((await archive(index(picture(7, false)))).kind, 'not_found', 'no front image');
  eq((await archive(index(picture(7, true, ['250'])))).kind, 'not_found', 'no 500 px version');
  const html = (status: number): Answer => ({ status, text: '<html>' });
  const refused: [string, number, Answer, string][] = [
    ['404, and there is no such item', 404, { json: {} }, 'not_found'],
    ['403 for an item taken down', 403, { json: { is_dark: true } }, 'not_found'],
    ['404, and the item has no index.json', 404, { json: { files: [{ name: 'a.jpg' }] } }, 'not_found'],
    ['404 for an index that exists', 404, { json: { files: [{ name: 'index.json' }] } }, 'retryable'],
    ['403 for everything (we are banned): later, not a "bad key"', 403, html(403), 'retryable'],
  ];
  for (const [what, status, metadata, want] of refused) eq((await archive(html(status), metadata)).kind, want, what);
  for (const status of [403, 404]) {
    const r = await archive(html(status), { status: 503, text: '', headers: { 'Retry-After': '90' } });
    eq([r.kind, r.kind === 'retryable' && r.status, r.kind === 'retryable' && r.retryAfter], ['retryable', 503, 90], `${status} that archive.org does not explain: its Retry-After counts`);
  }
  eq([(await archive({ status: 503, text: '' })).kind, http.asked.length], ['retryable', 3], '503: asked 3 times in all');
  eq((await archive('unreachable')).kind, 'retryable', 'no connection');
  const broken: [string, unknown][] = [
    ['not an object', []],
    ['no list', { images: null }],
    ['no front flag', { images: [{ id: 1 }] }],
    ['an id that is not a number', { images: [picture('../x')] }],
  ];
  for (const [what, json] of broken) eq((await archive({ json })).kind, 'retryable', what);
}

// -- Spotify's photos -------------------------------------------------------------

const APP = { clientId: 'client', clientSecret: 'secret' };
const TOKEN: Answer = { json: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 } };
const WIDE = 'https://i.scdn.co/image/wide';
const entry = (url: string | null) => url && { id: 'x', images: [{ url, width: 640 }, { url: `${url}-small`, width: 160 }] };
const spotify = (artistsAnswer: Answer, token: Answer = TOKEN) => route((url) => (url.hostname === 'accounts.spotify.com' ? token : artistsAnswer));
const tokens = () => http.asked.filter((a) => a.url.hostname === 'accounts.spotify.com').length;

async function photos() {
  console.log("— Spotify's photos —");
  const ask = async (artistsAnswer: Answer, token?: Answer) => {
    spotify(artistsAnswer, token);
    const r = await spotifyPhotos(APP, WHO)([ID]);
    return r.kind === 'found' ? [...r.value] : r.kind;
  };
  eq(await ask({ json: { artists: [entry(WIDE)] } }), [[ID, WIDE]], 'the widest photo');
  eq(await ask({ json: { artists: [{ id: ID, images: [] }] } }), [], 'no photo there');
  eq(await ask({ json: { artists: [null] } }), [], 'an artist Spotify does not have any more');
  eq(await ask({ status: 500, text: '' }), 'retryable', 'down');
  eq(await ask({ status: 429, text: '', headers: { 'Retry-After': '7200' } }), 'retryable', 'enough of us');
  eq(await ask({ json: { error: 'x' } }), 'retryable', 'talking nonsense');
  eq(await ask({ status: 403, text: '' }), 'config_error', 'refusing');
  eq([await ask({ json: { artists: [entry(WIDE)] } }, { status: 400, json: { error: 'invalid_client' } }), http.asked.length - tokens()], ['config_error', 0], 'a wrong key: no artist is asked for');

  const names = async (...all: unknown[]) => {
    spotify({ json: { artists: all } });
    const r = await spotifyNames(APP, WHO)(all.map((_, i) => String(i).padStart(22, '0')));
    return r.kind === 'found' ? [...r.value.values()] : r.kind;
  };
  eq([await names({ name: ' Korol ' }, null), await names({ name: 'Korol' }, { id: 'x' })], [['Korol'], 'retryable'], 'names: one that is gone is left out, one that cannot be read is asked for again');

  const many = Array.from({ length: 120 }, (_, i) => String(i).padStart(22, '0'));
  const batches: string[][] = [];
  route((url) => {
    if (url.hostname === 'accounts.spotify.com') return TOKEN;
    const ids = url.searchParams.get('ids')!.split(',');
    batches.push(ids);
    return { json: { artists: ids.map((id) => entry(id.endsWith('7') ? null : `https://i.scdn.co/image/${id}`)) } };
  });
  const source = spotifyPhotos(APP, WHO);
  const got = new Map<string, string>();
  for (let i = 0; i < many.length; i += 50) {
    const r = await source(many.slice(i, i + 50));
    if (r.kind === 'found') for (const [id, url] of r.value) got.set(id, url);
  }
  eq(batches.map((b) => b.length), [50, 50, 20], '50 at once');
  eq([...got], many.filter((id) => !id.endsWith('7')).map((id) => [id, `https://i.scdn.co/image/${id}`]), 'and each gets their own');
  eq(tokens(), 1, 'one access token for all');
  eq(await source(many.slice(0, 51)).then(() => 'asked', () => 'thrown'), 'thrown', 'no more than 50 in a request');

  eq(['7N42dgm5tFLK9N8MT7fHC7', '7N42dgm5tFLK9N8MT7fHC8', ID, 'z'.repeat(22)].map(isSpotifyId), [true, false, true, false], 'a Spotify ID holds 128 bits, no more');
}

// -- what every client says about itself -------------------------------------------

async function userAgent() {
  console.log('— User-Agent —');
  const clients: [string, string[], () => Promise<unknown>][] = [
    ['MusicBrainz', ['musicbrainz.org'], () => mbidByName('Sabaton', true, WHO)],
    ['fanart.tv', ['webservice.fanart.tv'], () => fanartImage(MBID_A, 'key', WHO)],
    ['archive.org', ['archive.org'], () => frontCover(MBID_A, WHO)],
    ['Spotify', ['accounts.spotify.com', 'api.spotify.com'], () => spotifyPhotos(APP, WHO)([ID])],
  ];
  for (const [what, hosts, call] of clients) {
    route((url) => (url.hostname === 'accounts.spotify.com' ? TOKEN : { status: 400, text: '' }));
    await call();
    eq(http.asked.map((a) => [a.url.hostname, a.headers.get('User-Agent')]), hosts.map((host) => [host, 'ConcertTracker/1.0']), `${what}: the application's name only`);
  }
}

async function main() {
  await choices();
  await names();
  await onSpotify();
  await releases();
  await fanartTv();
  await coverArt();
  await photos();
  await userAgent();
}

main().catch((e) => { bad++; console.error(e); }).finally(() => {
  console.log(`\n${passed} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
});
