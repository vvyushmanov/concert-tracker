/**
 * Unit tests for the filters of Concerts, Calendar and Map (#13): URL parsing and
 * writing, what each page applies and resets, the weekend check, matching and the
 * country options. No database.
 *
 *   npx tsx tests/concert-filters.test.ts
 */
import { DAY_SECONDS } from '@/lib/concertDates';
import {
  DEFAULT_FILTERS,
  LENSES,
  YEAR,
  activeFilterCount,
  activeLens,
  clearedFilters,
  clearedOnCalendar,
  clearedOnMap,
  concertHref,
  countryOptions,
  filterPageHref,
  filtersToParams,
  forCalendar,
  forMap,
  hasWeekendDay,
  lensCounts,
  livePeriod,
  matchesFilters,
  pageFilterCount,
  parseFilters,
  periodWindow,
  sortOf,
  toggleLens,
  tourSortOf,
  withoutHome,
  type ConcertFilters,
  type FilterableConcert,
} from '@/lib/concertFilters';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) {
    passed++;
    console.log(`  ✅ ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ ${msg}`);
  }
}
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(ok, ok ? msg : `${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const parse = (qs: string) => parseFilters(new URLSearchParams(qs));
const F = (over: Partial<ConcertFilters> = {}): ConcertFilters => ({ ...DEFAULT_FILTERS, ...over });

// Real days, stored as midnight UTC: 15 March 2027 is a Monday.
const day = (d: number) => Date.UTC(2027, 2, d) / 1000;
const MON = day(15), TUE = day(16), WED = day(17), THU = day(18), FRI = day(19), SAT = day(20), SUN = day(21);

// ── parseFilters ─────────────────────────────────────────────────────────────
console.log('\nparseFilters');
eq(parse(''), DEFAULT_FILTERS, 'empty params give the defaults');
eq(
  parse('lens=near&q=Paris&city=Lyon&when=90&cc=fr,de&fav=1&wknd=1&past=1&sort=recent&period=30&friends=7,3&shared=1'),
  { lens: 'near', q: 'Paris', city: 'Lyon', when: 90, cc: ['fr', 'de'], fav: true, wknd: true, past: true, sort: 'recent', view: 'timeline', tsort: null, period: 30, friends: [7, 3], shared: true },
  'every key is parsed'
);
eq(parse('saved=1').lens, 'saved', 'a link from before the lenses: saved=1 is the Saved lens');
eq(parse('near=1&sort=distance').lens, 'near', 'and near=1 is Closer to home');
eq(parse('lens=near&saved=1').lens, 'near', 'lens wins over the old key');
eq([parse('lens=soon').lens, parse('lens=nope').lens], [null, null], '"soon" (it is when=30) and junk are no lens');
eq(parse('when=45').when, 0, 'when outside the options falls back to 0');
eq(parse('when=abc').when, 0, 'a non-numeric when falls back to 0');
eq(sortOf(parse('sort=artist')), 'date', 'sort=artist (not offered on the page) falls back to date');
eq(sortOf(parse('sort=nope')), 'date', 'unknown sort falls back to date');
eq(parse('cc=fr,,DE,xyz,fr').cc, ['fr', 'de'], 'cc drops junk, lower-cases and removes duplicates');
eq(parse('wknd=true&saved=0&past=yes').wknd, false, 'a boolean is only "1"');
eq(parse('q=  Düs ').q, '  Düs ', 'q is kept as typed');
eq(parse('period=2027-03-15_2027-03-17').period, [MON, WED], 'a period of days');
eq(parse('period=2027-03-15_2027-03-15').period, [MON, MON], 'of one day');
eq(
  ['45', '365', 'abc', '2027-03-17_2027-03-15', '2027-02-30_2027-03-15', '2027-03-15', '2027-03-15_', '2027-03-15_2027-03-16_2027-03-17'].map((p) => parse(`period=${p}`).period),
  Array(8).fill(YEAR),
  'any other period is the default one: unknown days, backwards, not a day, one or three of them'
);
eq(parse('friends=3,x,-1,0,3,1e3,99999999999,4,5,6,7,8').friends, [3, 4, 5, 6, 7], 'friends: ids only, each once, five at most');

// ── filtersToParams ──────────────────────────────────────────────────────────
console.log('\nfiltersToParams');
eq(filtersToParams(DEFAULT_FILTERS).toString(), '', 'defaults leave nothing in the URL');
const full: ConcertFilters = {
  lens: 'near', q: 'Düsseldorf', city: 'Köln', when: 180, cc: ['fr', 'de'], fav: true, wknd: true, past: true, sort: 'distance', view: 'tours', tsort: 'distance',
  period: [MON, SAT], friends: [4, 2], shared: true,
};
eq(parseFilters(filtersToParams(full)), full, 'a fully set filter round-trips');
eq(filtersToParams(F({ period: [MON, SAT] })).toString(), 'period=2027-03-15_2027-03-20', 'a period of days can be read in the URL');
eq(parseFilters(filtersToParams(F({ period: 60 }))), F({ period: 60 }), 'and one of the usual periods round-trips');
{
  const p = filtersToParams(F({ q: 'new' }), 'concert=12&q=old');
  eq(p.get('concert'), '12', 'other keys of the base are kept');
  eq(p.get('q'), 'new', 'owned keys are replaced');
}
eq(filtersToParams(F(), 'concert=12&when=30&cc=fr').toString(), 'concert=12', 'a reset removes the old filter keys');
eq(filtersToParams(F({ q: '   ' })).has('q'), false, 'a whitespace-only q is dropped');
eq(filtersToParams(F({ q: ' a ' })).get('q'), ' a ', 'a real q is written as typed');

// ── activeFilterCount ────────────────────────────────────────────────────────
console.log('\nactiveFilterCount');
eq(activeFilterCount(DEFAULT_FILTERS), 0, 'none for the defaults');
eq(activeFilterCount(F({ q: 'x', sort: 'recent', past: true })), 0, 'search, sort and past do not count');
eq(activeFilterCount(full), 6, 'when + the city + 2 countries + favorites + wknd = 6; the lens is not behind the button');
eq(filtersToParams(F(), 'saved=1&near=1&concert=3').toString(), 'concert=3', 'the old keys go with the next change');
eq(withoutHome(full), { ...full, lens: null, sort: null, tsort: null }, 'no home city: the near lens and the distance sort do nothing');
eq(withoutHome(F({ sort: 'recent' })).sort, 'recent', 'no home city: other sorts stay');

// ── one state for three pages (#13) ──────────────────────────────────────────
console.log('\nConcerts, Calendar and Map');
{
  const NOW = MON;
  const shared = { q: 'Düsseldorf', city: 'Köln', cc: ['fr', 'de'], fav: true, wknd: true };
  eq(forCalendar(full), F({ ...shared, lens: 'near', past: true }), "the calendar: not the list's period and orders, not what is the map's");
  eq(forMap(full, [2, 4], NOW), F({ ...shared, lens: 'near', period: [MON, SAT], friends: [4, 2], shared: true }), "the map: with its own, without the list's");
  eq([forCalendar(F({ lens: 'new' })).lens, forMap(F({ lens: 'new' }), [], NOW).lens], [null, null], '"new since last visit" is only on the list');
  eq([forCalendar(F({ lens: 'saved' })).lens, forMap(F({ lens: 'saved' }), [], NOW).lens], ['saved', 'saved'], '"saved" is on all three');
  eq(forMap(full, [2], NOW).friends, [2], "a link's friends: only those who are the user's too");
  eq(forMap(full, [], NOW).shared, false, 'nobody to share with: nothing is shared');

  const only = { when: 180, past: true, sort: 'distance', view: 'tours', tsort: 'distance' } as const;
  const mapOnly = { period: [MON, SAT] as [number, number], friends: [4, 2], shared: true };
  eq(clearedFilters(full), F({ ...only, ...mapOnly, when: 0 }), "Reset on the list: what is the map's stays");
  eq(clearedOnCalendar(full), F({ ...only, ...mapOnly }), "Reset on the calendar: what is the list's or the map's stays");
  eq(clearedOnMap(full), F(only), "Reset on the map: what is the list's stays");
  eq([clearedOnMap(F({ lens: 'new' })).lens, clearedOnCalendar(F({ lens: 'new' })).lens], ['new', 'new'], '"new since last visit" stays too');
  for (const [page, count] of [
    ['calendar', pageFilterCount(forCalendar(clearedOnCalendar(full)))],
    ['map', pageFilterCount(forMap(clearedOnMap(full), [2, 4], NOW))],
    ['list', activeFilterCount(clearedFilters(full))],
  ]) eq(count, 0, `nothing is counted after Reset: ${page}`);
  eq(pageFilterCount(forCalendar(full)), 7, 'the calendar counts the search, the city, 2 countries, the favorites, the weekend, the lens');
  eq(pageFilterCount(forMap(full, [2, 4], NOW)), 11, 'the map also the period, 2 friends, "shared"');
  eq(pageFilterCount(forCalendar(F({ q: '  ', past: true }))), 0, 'an empty search and past concerts are no filter');

  const query = filtersToParams(full).toString();
  eq(['/', '/calendar', '/map'].map((href) => filterPageHref(href, query)), [`/?${query}`, `/calendar?${query}`, `/map?${query}`], 'a link to one of the three has the filters');
  eq([filterPageHref('/artists', query), filterPageHref('/map', '')], ['/artists', '/map'], 'another page has none, and no filters leave no "?"');
  eq([concertHref(7, ''), concertHref(7, 'cc=tr')], ['/?concert=7', '/?cc=tr&concert=7'], 'a concert opens over the list as it was');
}

console.log("\nthe map's period");
{
  const last = (days: number) => MON + (days - 1) * DAY_SECONDS;
  eq(periodWindow(7, MON), { startDate: MON, endDate: SUN + DAY_SECONDS - 1 }, 'seven days: today is the first');
  eq(periodWindow([TUE, TUE], MON), { startDate: TUE, endDate: WED - 1 }, 'one day, to its last second');
  eq(livePeriod(30, MON), 30, 'the next 30 days stay that');
  eq(livePeriod([WED, SAT], MON), [WED, SAT], 'days ahead stay as they are');
  eq(livePeriod([MON, SAT], WED), [WED, SAT], 'days that are over are left out');
  eq(livePeriod([MON, TUE], WED), YEAR, 'a period that is over is the default one');
  eq(livePeriod([MON, last(30)], MON), 30, 'from today for 30 days is "the next 30 days"');
  eq(livePeriod([WED, last(500)], MON), [WED, last(YEAR)], 'the map ends a year ahead');
  eq(livePeriod([MON, last(500)], MON), YEAR, 'and all of it is the default');
}

// ── lenses ───────────────────────────────────────────────────────────────────
console.log('\nlenses');
eq([activeLens(F()), activeLens(F({ when: 30 })), activeLens(F({ when: 90 })), activeLens(F({ when: 30, lens: 'saved' }))], [null, 'soon', null, 'saved'], '"coming up" is 30 days without another lens');
eq(toggleLens(F({ cc: ['fr'] }), 'soon'), F({ cc: ['fr'], when: 30 }), 'coming up sets 30 days, the rest stays');
eq(toggleLens(F({ when: 90 }), 'saved'), F({ when: 90, lens: 'saved' }), 'another lens keeps the chosen period');
eq(toggleLens(F({ when: 30 }), 'saved'), F({ lens: 'saved' }), 'one at a time: saved replaces coming up');
eq(toggleLens(F({ lens: 'saved' }), 'saved'), F(), 'a second tap turns it off');
eq(sortOf(toggleLens(F(), 'near')), 'distance', 'closer to home sorts by distance');
eq(sortOf(toggleLens(toggleLens(F(), 'near'), 'near')), 'date', 'and by date again when it is off');
{
  const chosen = F({ sort: 'distance' });
  eq(toggleLens(toggleLens(chosen, 'near'), 'near'), chosen, 'a distance sort the user chose outlives the lens');
  eq(toggleLens(toggleLens(chosen, 'near'), 'saved').sort, 'distance', 'also when another lens replaces it');
  eq(sortOf(F({ lens: 'near', sort: 'date' })), 'date', 'by date with closer to home, when chosen');
}
eq(toggleLens(toggleLens(F(), 'near'), 'near'), F(), 'and gives the date order back');
eq(toggleLens(toggleLens(F(), 'near'), 'soon'), F({ when: 30 }), 'also when another lens takes over');
eq(toggleLens(F({ sort: 'playcount' }), 'near'), F({ lens: 'near', sort: 'playcount' }), 'a chosen sort stays');
eq(clearedFilters(F({ lens: 'near', cc: ['fr'], q: 'x', past: true })), F({ past: true }), 'clear all: past stays');
eq(clearedFilters(F({ lens: 'near', sort: 'distance', wknd: true })), F({ sort: 'distance' }), 'clear all: a chosen sort stays');
eq(clearedFilters(F({ view: 'tours', tsort: 'dates', q: 'x' })), F({ view: 'tours', tsort: 'dates' }), 'clear all: the tours view and its sort stay');

console.log('\nthe tours view');
eq([parse('view=tours').view, parse('view=nope').view, parse('').view], ['tours', 'timeline', 'timeline'], 'view');
eq(tourSortOf(parse('view=tours')), 'playcount', 'most listened first');
eq(tourSortOf(parse('view=tours&lens=near')), 'distance', 'the closest first with closer to home');
eq(tourSortOf(parse('view=tours&lens=near&tsort=dates')), 'dates', 'a chosen order stays');
eq(tourSortOf(parse('tsort=nope')), 'playcount', 'unknown order: the default');
eq(sortOf(parse('view=tours&tsort=dates')), 'date', 'the timeline keeps its own order');

// ── hasWeekendDay ────────────────────────────────────────────────────────────
console.log('\nhasWeekendDay');
eq(hasWeekendDay({ dateStart: WED, dateEnd: WED }), false, 'a Wednesday is not a weekend');
eq(hasWeekendDay({ dateStart: FRI, dateEnd: FRI }), true, 'a Friday is');
eq(hasWeekendDay({ dateStart: SAT }), true, 'a Saturday is');
eq(hasWeekendDay({ dateStart: SUN, dateEnd: SUN }), true, 'a Sunday is');
eq(hasWeekendDay({ dateStart: MON, dateEnd: WED }), false, 'Mon–Wed has no weekend day');
eq(hasWeekendDay({ dateStart: WED, dateEnd: SAT }), true, 'Wed–Sat reaches the weekend');
eq(hasWeekendDay({ dateStart: WED, dateEnd: null }), false, 'a null dateEnd is one day');
eq(hasWeekendDay({ dateStart: WED, dateEnd: MON }), false, 'dateEnd before dateStart is one day');
eq(hasWeekendDay({ dateStart: FRI, dateEnd: THU }), true, 'dateEnd before dateStart on a Friday is still that Friday');
eq(hasWeekendDay({ dateStart: MON, dateEnd: MON + 60 * DAY_SECONDS }), true, 'a long run is checked over its first week');

// ── matchesFilters ───────────────────────────────────────────────────────────
console.log('\nmatchesFilters');
const TODAY = MON;
function mk(over: Partial<FilterableConcert> = {}): FilterableConcert {
  return {
    id: 1,
    eventName: 'Some Fest',
    venue: 'Arena',
    dateStart: WED,
    dateEnd: WED,
    status: 'NONE',
    countryObj: { name: 'France', code: 'FR' },
    artists: [{ isPrimary: true, artist: { id: 1, name: 'Mötley Crüe' } }],
    ...over,
  };
}
check(matchesFilters(mk(), DEFAULT_FILTERS, TODAY), 'the defaults let everything through');
check(matchesFilters(mk(), F({ q: 'motley' }), TODAY), 'search ignores diacritics and case (lineup artist)');
check(!matchesFilters(mk(), F({ q: 'metallica' }), TODAY), 'search rejects a non-match');

const inside = mk({ dateStart: TODAY + 20 * DAY_SECONDS, dateEnd: TODAY + 20 * DAY_SECONDS });
const beyond = mk({ dateStart: TODAY + 40 * DAY_SECONDS, dateEnd: TODAY + 40 * DAY_SECONDS });
const past = mk({ dateStart: TODAY - 10 * DAY_SECONDS, dateEnd: TODAY - 10 * DAY_SECONDS });
check(matchesFilters(inside, F({ when: 30 }), TODAY), 'when: a concert inside the window passes');
check(!matchesFilters(beyond, F({ when: 30 }), TODAY), 'when: an upcoming concert beyond the window fails');
check(matchesFilters(past, F({ when: 30 }), TODAY), 'when: a past concert passes regardless');
check(
  matchesFilters(mk({ dateStart: TODAY + 30 * DAY_SECONDS, dateEnd: TODAY + 30 * DAY_SECONDS }), F({ when: 30 }), TODAY),
  'when: the last day of the window is inside'
);

check(matchesFilters(mk(), F({ cc: ['fr'] }), TODAY), 'cc compares the lower-cased country code');
check(!matchesFilters(mk(), F({ cc: ['de'] }), TODAY), 'cc rejects another country');
check(!matchesFilters(mk({ countryObj: null }), F({ cc: ['fr'] }), TODAY), 'cc rejects a concert without a country');

{
  const at = (originalCity: string, over: Partial<FilterableConcert> = {}) => mk({ cityMapping: { originalCity }, ...over });
  const passes = (c: FilterableConcert, city: string) => matchesFilters(c, F({ city }), TODAY);
  check(passes(at('Besançon'), 'Besancon') && passes(at('Istanbul'), 'İSTANBUL'), 'city ignores accents and case');
  check(!passes(at('München', { venue: 'Backstein Halle', eventName: 'Halle Metal Fest' }), 'Halle'), 'city: a venue or an event of that name is not the city');
  check(!passes(at('Esch-sur-Alzette', { countryObj: { name: 'Luxembourg', code: 'LU' } }), 'Luxembourg'), 'city: nor is the country');
  check(!passes(at('Halle/Westfalen'), 'Halle') && !passes(at('Venice'), 'Nice'), 'city: nor another city with the name in its own');
  check(passes(at('Lille (Wasquehal)'), 'Lille'), 'city: a suburb belongs to it');
  check(!passes(at('Lille'), 'Lille (Wasquehal)'), 'city: it is not in its suburb');
  check(!passes(at('Frankfurt (Oder)'), 'Frankfurt') && passes(at('Frankfurt (Oder)'), 'Frankfurt (Oder)'), 'city: Frankfurt (Oder) is no part of Frankfurt');
  check(!passes(mk({ cityMapping: null }), 'Lille'), 'city rejects a concert without one');
}

check(!matchesFilters(mk(), F({ wknd: true }), TODAY), 'wknd rejects a Wednesday');
check(matchesFilters(mk({ dateStart: SAT, dateEnd: SAT }), F({ wknd: true }), TODAY), 'wknd passes a Saturday');

{
  const artist = (id: number, favorite?: boolean) => ({ artistId: id, isPrimary: id === 1, artist: { id, name: `Band ${id}`, followed: true, favorite } });
  check(!matchesFilters(mk({ artists: [artist(1), artist(2, false)] }), F({ fav: true }), TODAY), 'fav rejects a concert without a favorite artist');
  check(matchesFilters(mk({ artists: [artist(1), artist(2, true)] }), F({ fav: true }), TODAY), 'fav passes one with a favorite, headliner or not');
}

check(!matchesFilters(mk(), F({ lens: 'saved' }), TODAY), 'saved rejects a concert without a mark');
check(matchesFilters(mk({ status: 'INTERESTED' }), F({ lens: 'saved' }), TODAY), 'saved passes an interested one');
check(matchesFilters(mk({ status: 'GOING' }), F({ lens: 'saved' }), TODAY), 'saved passes a going one');
check(!matchesFilters(mk(), F({ lens: 'near' }), TODAY), 'near rejects a concert with an unknown distance');
check(matchesFilters(mk({ near: true }), F({ lens: 'near' }), TODAY), 'near passes one within the threshold');

{
  const c = mk({ dateStart: TODAY + 40 * DAY_SECONDS, dateEnd: TODAY + 40 * DAY_SECONDS, countryObj: { name: 'Germany', code: 'DE' } });
  const f = F({ when: 30, cc: ['fr'], wknd: true, lens: 'saved' });
  check(!matchesFilters(c, f, TODAY), 'a concert failing all four facets is out');
  check(!matchesFilters(c, f, TODAY, 'when'), 'skip=when still applies cc, wknd, lens');
  const onlyWhen = F({ when: 30 });
  check(matchesFilters(c, onlyWhen, TODAY, 'when'), 'skip=when leaves out only when');
  check(matchesFilters(c, F({ cc: ['fr'] }), TODAY, 'cc'), 'skip=cc leaves out only cc');
  check(matchesFilters(c, F({ wknd: true }), TODAY, 'wknd'), 'skip=wknd leaves out only wknd');
  check(matchesFilters(c, F({ lens: 'saved' }), TODAY, 'lens'), 'skip=lens leaves out only the lens');
  check(!matchesFilters(c, F({ cc: ['fr'], lens: 'saved' }), TODAY, 'cc'), 'skip=cc keeps the lens');
  check(!matchesFilters(c, F({ q: 'metallica' }), TODAY, 'cc'), 'skip never leaves out the search');
}

// ── countryOptions ───────────────────────────────────────────────────────────
console.log('\ncountryOptions');
const fr = (id: number, over: Partial<FilterableConcert> = {}) => mk({ id, countryObj: { name: 'France', code: 'FR' }, ...over });
const de = (id: number, over: Partial<FilterableConcert> = {}) => mk({ id, countryObj: { name: 'Germany', code: 'DE' }, ...over });
const at = (id: number, over: Partial<FilterableConcert> = {}) => mk({ id, countryObj: { name: 'Austria', code: 'AT' }, ...over });
const list = [fr(1), fr(2, { status: 'INTERESTED' }), de(3), de(4, { status: 'INTERESTED' }), at(5), mk({ id: 6, countryObj: null }), mk({ id: 7, countryObj: { name: 'Nowhere', code: '' } })];

eq(
  countryOptions(list, DEFAULT_FILTERS, TODAY),
  [
    { code: 'de', name: 'Germany', count: 2 },
    { code: 'fr', name: 'France', count: 2 },
    { code: 'at', name: 'Austria', count: 1 },
  ].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  'sorted by count desc then name; concerts without a code are skipped'
);
eq(
  countryOptions(list, F({ cc: ['at'] }), TODAY).map((o) => [o.code, o.count]),
  [['fr', 2], ['de', 2], ['at', 1]].sort((a, b) => (b[1] as number) - (a[1] as number)),
  'counts ignore the cc filter'
);
eq(
  countryOptions(list, F({ lens: 'saved' }), TODAY).map((o) => [o.code, o.count]),
  [['fr', 1], ['de', 1], ['at', 0]],
  'counts respect the other filters (a country with none left stays, at 0)'
);
eq(countryOptions([], DEFAULT_FILTERS, TODAY), [], 'no concerts, no options');
eq(
  countryOptions([fr(1)], F({ cc: ['tr', 'rs'] }), TODAY, { tr: 'Turkey' }),
  [{ code: 'fr', name: 'France', count: 1 }, { code: 'rs', name: 'RS', count: 0 }, { code: 'tr', name: 'Turkey', count: 0 }],
  'a chosen country without a concert is there to take back, by its name where it is known'
);
eq(countryOptions([fr(1)], F({ cc: ['tr'] }), TODAY, { tr: 'Turkey', at: 'Austria' }, ['fr', 'at', 'tr']).map((o) => `${o.name} ${o.count}`), ['France 1', 'Austria 0', 'Turkey 0'], 'and so is one to keep, each once');

// ── lensCounts ───────────────────────────────────────────────────────────────
console.log('\nlensCounts');
{
  const far = { dateStart: TODAY + 60 * DAY_SECONDS, dateEnd: TODAY + 60 * DAY_SECONDS };
  const all = [fr(1, { near: true, news: 'tour' }), fr(2, { status: 'GOING', ...far }), de(3, { status: 'INTERESTED' }), de(4, { near: true, ...far })];
  eq(lensCounts(all, F(), TODAY), { soon: 2, near: 2, saved: 2, new: 1 }, 'over the whole list');
  eq(lensCounts(all, F({ cc: ['fr'] }), TODAY), { soon: 1, near: 1, saved: 1, new: 1 }, 'with the other filters');
  for (const f of [F(), F({ cc: ['de'] }), F({ when: 30 }), F({ lens: 'near' }), F({ when: 90, lens: 'saved' })]) {
    const counts = lensCounts(all, f, TODAY);
    const opened = LENSES.map((l) => all.filter((c) => matchesFilters(c, activeLens(f) === l ? f : toggleLens(f, l), TODAY)).length);
    eq(LENSES.map((l) => counts[l]), opened, `each count is the length of the list it opens (${filtersToParams(f) || 'no filters'})`);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
