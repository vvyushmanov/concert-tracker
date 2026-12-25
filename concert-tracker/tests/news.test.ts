/**
 * Unit tests for visits and what counts as new (#40). No database.
 *
 *   npx tsx tests/news.test.ts
 */
import { classifyNews, isNew, type NewsConcert, type NewsContext } from '@/lib/news';
import { tourKey } from '@/lib/tours';
import { afterPageLoad, COMMIT_LAG_SECONDS, VISIT_GAP_SECONDS, type VisitState } from '@/lib/visits';

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
    console.log(`  ✅ ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const HOUR = 3600;
const DAY = 24 * HOUR;
const T = 1_800_000_000;

console.log('visits');
{
  const first = afterPageLoad({ lastLoadAt: null, seenUntil: null }, T);
  eq(first, { lastLoadAt: T, seenUntil: T }, 'a first visit has seen everything there is');

  // Page loads of two visits, and the line after each.
  let s: VisitState = first;
  const load = (at: number) => (s = afterPageLoad(s, at)).seenUntil;
  eq(load(T + 50 * 60), T, 'a reload within the hour is the same visit');
  eq(load(T + 105 * 60), T, 'the gap counts from the last load, not from the start of the visit');
  const last = T + 105 * 60;
  eq(load(last + 2 * DAY), last - COMMIT_LAG_SECONDS, 'the next visit: seen up to the last load of the previous one');
  eq(load(last + 2 * DAY + 60), last - COMMIT_LAG_SECONDS, 'a reload keeps the line');
  eq(load(last + 5 * DAY), last + 2 * DAY + 60 - COMMIT_LAG_SECONDS, 'and the visit after moves it on');

  eq(afterPageLoad({ lastLoadAt: T, seenUntil: 0 }, T + VISIT_GAP_SECONDS).seenUntil, T - COMMIT_LAG_SECONDS, 'an hour without a load starts a new visit');
  eq(afterPageLoad({ lastLoadAt: T, seenUntil: T + 600 }, T + DAY).seenUntil, T + 600, '"mark all as seen" is not undone by the next visit');
  eq(afterPageLoad({ lastLoadAt: T, seenUntil: T - DAY }, T - 300), { lastLoadAt: T, seenUntil: T - DAY }, 'a late report of an older load changes nothing');
  eq(afterPageLoad({ lastLoadAt: null, seenUntil: T + 5 }, T).seenUntil, T + 5, 'marked as seen before the first load was recorded: kept');
}

let id = 0;
function concert(over: Partial<NewsConcert> & { artist?: [number, string]; city?: string } = {}): NewsConcert {
  const [artistId, name] = over.artist ?? [1, 'Ashen Meridian'];
  return {
    id: ++id, eventName: `${name} - Hollow Sun Tour`, dateStart: T + 40 * DAY, dateEnd: T + 40 * DAY,
    performers: '[]', countryId: 10, createdAt: T - 30 * DAY,
    artists: [{ artistId, createdAt: 0, tellSince: null, isPrimary: true, artist: { id: artistId, name } as never }],
    ...over,
  };
}
const ctx = (over: Partial<NewsContext> = {}): NewsContext => ({
  seenUntil: T,
  followedAt: new Map([[1, T - 90 * DAY], [2, T - 90 * DAY]]),
  countryAt: new Map([[10, T - 90 * DAY]]),
  ...over,
});

console.log('\nisNew');
eq(isNew(concert({ createdAt: T + 1 }), ctx()), true, 'added after the line');
eq(isNew(concert({ createdAt: T }), ctx()), false, 'added at the line: seen');
eq(isNew(concert({ createdAt: T + 1, delistedAt: T + 2 }), ctx()), false, 'the source has dropped it since: probably off, no news');
eq(isNew(concert({ createdAt: T + 1 }), ctx({ followedAt: new Map([[1, T + 2]]) })), false, 'on the list only because the artist was followed since');
eq(isNew(concert({ createdAt: T + 5 }), ctx({ followedAt: new Map([[1, T + 2]]) })), true, 'followed since, and then a concert was added: news');
eq(isNew(concert({ createdAt: T + 1 }), ctx({ countryAt: new Map([[10, T + 2]]) })), false, 'on the list only because the country was turned on since');
eq(isNew(concert({ createdAt: T + 1 }), ctx({ countryAt: new Map() })), true, 'no countries chosen: no country rule');
eq(
  isNew(
    concert({
      createdAt: T + 1,
      artists: [
        { artistId: 7, createdAt: 0, tellSince: null, isPrimary: true, artist: { id: 7, name: 'Headliner' } as never },
        { artistId: 2, createdAt: 0, tellSince: null, isPrimary: false, artist: { id: 2, name: 'Support' } as never },
      ],
    }),
    ctx({ followedAt: new Map([[7, T + 9], [2, T - DAY]]) })
  ),
  true,
  'one artist followed in time is enough'
);

console.log('\nnew tour, new date');
{
  const known = concert();
  const date = concert({ createdAt: T + 1 });
  const t1 = concert({ createdAt: T + 1, artist: [2, 'Vow of Salt'] });
  const t2 = concert({ createdAt: T + 9, artist: [2, 'Vow of Salt'] });
  const news = classifyNews([known, date, t1, t2], ctx());
  eq([known, date, t1, t2].map((c) => news.get(c.id) ?? null), [null, 'date', 'tour', 'tour'], 'one more date of a known tour; every date of a tour first seen now');

  const again = concert({ createdAt: T + 1, artist: [2, 'Vow of Salt'] });
  eq(classifyNews([again], ctx({ knownTours: new Set([tourKey(again)]) })).get(again.id), 'date', 'a tour known from its past dates');

  const kept = concert({ createdAt: T + 1, artist: [2, 'Vow of Salt'], eventName: 'Vow of Salt - Salt Roads' });
  const dropped = concert({ createdAt: T + 1, artist: [2, 'Vow of Salt'], eventName: 'Vow of Salt - Salt Roads', delistedAt: T + 9 });
  eq([...classifyNews([kept, dropped], ctx())], [[kept.id, 'tour']], 'a new tour stays one when a date is dropped before the user saw it');

  const late = ctx({ followedAt: new Map([[1, T + 50]]) });
  const before = concert({ createdAt: T + 1 });
  const after = concert({ createdAt: T + 60 });
  eq([...classifyNews([before, after], late)], [[after.id, 'date']], 'a tour the user met by following its artist is known');
}

console.log('\nAn artist joins the bill');
{
  const link = (artistId: number, createdAt: number) => ({ artistId, createdAt, tellSince: null as number | null, isPrimary: artistId === 9, artist: { id: artistId, name: `Artist ${artistId}` } as never });
  const old = { createdAt: T - 30 * DAY };
  eq(isNew(concert({ ...old, artists: [link(9, T - 30 * DAY), link(1, T + 1)] }), ctx()), true, 'a followed artist was added to an old show: it is on the list only since');
  eq(isNew(concert({ ...old, artists: [link(2, T - 30 * DAY), link(1, T + 1)] }), ctx()), false, 'the show was on the list for another artist');
  eq(isNew(concert({ ...old, artists: [link(9, T - 30 * DAY), link(1, T + 1)] }), ctx({ followedAt: new Map([[1, T + 2]]) })), false, 'followed after they joined: no news');
  const joined = (markedAt: number | null) => isNew(concert({ ...old, markedAt, artists: [link(9, T - 30 * DAY), link(1, T + 5)] }), ctx());
  eq([joined(null), joined(T - DAY), joined(T + 1), joined(T + 9)], [true, false, false, true], 'already on the list for its mark when they joined: no news; marked after they joined: still news');
  const told = (tellSince: number, followedAt: number) => isNew(concert({ createdAt: T + 1, artists: [{ ...link(1, T + 1), tellSince }] }), ctx({ followedAt: new Map([[1, followedAt]]) }));
  eq([told(T - 9 * DAY, T - 20 * DAY), told(T - 9 * DAY, T - 8 * DAY), told(T + 9 * DAY, T + 2)], [true, false, false], 'a tour that a search finds late is news only for who waited for it when it began to look (#344)');
  eq(isNew(concert({ createdAt: T + 1, markedAt: T + 9, artists: [link(1, T + 1), link(2, T + 20)] }), ctx()), true, 'a new show the user has marked stays new for this visit, also when another artist joins');
}

console.log('\ntourKey');
{
  const a = concert();
  const same = (over: Parameters<typeof concert>[0]) => tourKey(a) === tourKey(concert(over));
  eq(same({ eventName: 'ASHEN MERIDIAN – Hollow  Sun Tour' }), true, 'case, dashes and spaces do not matter');
  eq(same({ eventName: 'Ashen Meridian - Hollow Sun Tour 2028' }), false, 'another name is another tour');
  eq(tourKey(concert({ eventName: 'Tour 2027' })) === tourKey(concert({ eventName: 'Tour 2027', artist: [2, 'Vow of Salt'] })), false, 'a common name, another artist: another tour');
  const fest = { dateEnd: T + 42 * DAY, eventName: 'Rust Valley Open Air' };
  eq(tourKey(concert(fest)) === tourKey(concert(fest)), false, 'festivals never group');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
