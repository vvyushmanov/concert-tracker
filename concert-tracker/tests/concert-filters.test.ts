/**
 * Unit tests for the concerts page filters (#13): URL parsing and writing,
 * the weekend check, matching and the country options. No database.
 *
 *   npx tsx tests/concert-filters.test.ts
 */
import { DAY_SECONDS } from '@/lib/concertDates';
import {
  DEFAULT_FILTERS,
  LENSES,
  activeFilterCount,
  activeLens,
  clearedFilters,
  countryOptions,
  filtersToParams,
  hasWeekendDay,
  lensCounts,
  matchesFilters,
  parseFilters,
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
  parse('lens=near&q=Paris&when=90&cc=fr,de&wknd=1&past=1&sort=recent'),
  { lens: 'near', q: 'Paris', when: 90, cc: ['fr', 'de'], wknd: true, past: true, sort: 'recent', view: 'timeline', tsort: null },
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

// ── filtersToParams ──────────────────────────────────────────────────────────
console.log('\nfiltersToParams');
eq(filtersToParams(DEFAULT_FILTERS).toString(), '', 'defaults leave nothing in the URL');
const full: ConcertFilters = {
  lens: 'near', q: 'Düsseldorf', when: 180, cc: ['fr', 'de'], wknd: true, past: true, sort: 'distance', view: 'tours', tsort: 'distance',
};
eq(parseFilters(filtersToParams(full)), full, 'a fully set filter round-trips');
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
eq(activeFilterCount(full), 4, 'when + 2 countries + wknd = 4; the lens is not behind the button');
eq(filtersToParams(F(), 'saved=1&near=1&concert=3').toString(), 'concert=3', 'the old keys go with the next change');
eq(withoutHome(full), { ...full, lens: null, sort: null, tsort: null }, 'no home city: the near lens and the distance sort do nothing');
eq(withoutHome(F({ sort: 'recent' })).sort, 'recent', 'no home city: other sorts stay');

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
    artists: [{ artistId: 1, isPrimary: true, artist: { id: 1, name: 'Mötley Crüe' } }],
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

check(!matchesFilters(mk(), F({ wknd: true }), TODAY), 'wknd rejects a Wednesday');
check(matchesFilters(mk({ dateStart: SAT, dateEnd: SAT }), F({ wknd: true }), TODAY), 'wknd passes a Saturday');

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
