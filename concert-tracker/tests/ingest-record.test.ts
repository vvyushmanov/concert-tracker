/**
 * Unit test for what the ingest asks of a record before any database work: lib/ingest/record.ts and
 * normalizeCity() of lib/ingest/city.ts.
 *   npx tsx tests/ingest-record.test.ts
 */
import { normalizeCity } from '@/lib/ingest/city';
import { given, lineupsMissing, NO_LINEUP, parseDay, problemOf, storedJson, wasLineupMissing } from '@/lib/ingest/record';

let passed = 0;
let failed = 0;
const same = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [got, want].map((v) => JSON.stringify(v));
  g === w ? passed++ : failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n     got  ${g}\n     want ${w}`);
};
const throwsFor = (text: string | null) => {
  try {
    parseDay(text);
    return false;
  } catch {
    return true;
  }
};
const MAR15 = Date.UTC(2027, 2, 15) / 1000;

console.log('— days are midnight UTC in every time zone (#31) —');
for (const tz of ['America/New_York', 'UTC', 'Asia/Tbilisi']) {
  process.env.TZ = tz;
  same(parseDay('2027-03-15'), MAR15, `${tz}: 2027-03-15`);
}
same(parseDay('2038-01-19'), 2147472000, 'the last day the column can hold');
same(parseDay('2027-3-5'), Date.UTC(2027, 2, 5) / 1000, 'single digits will do');
for (const bad of [null, '', ' ', '2027-03-15T20:00:00', '2027-05-20T20:00:00+02:00', '1804982400', '2027-02-30', 'soon', '0001-01-01', '2038-01-20'])
  same(throwsFor(bad), true, `${JSON.stringify(bad)} is refused`);

console.log('— what makes a record invalid (#60, #68) —');
const record = { event_url: 'https://test.example/1', performers: ['A'], city: 'Berlin', country: 'Germany', date_start: '2027-03-15' };
const cases: [unknown, string | null][] = [
  [record, null],
  [{ ...record, venue: null, date_end: null, ticket_links: null, event_name: '' }, null],
  ['not an object', 'the record is no object'],
  [null, 'the record is no object'],
  [[], 'the record is no object'],
  [{ ...record, event_url: null }, 'no event_url'],
  [{ ...record, event_url: '  ' }, 'no event_url'],
  [{ ...record, event_url: 'x'.repeat(501) }, 'event_url longer than 500 characters'],
  [{ ...record, venue: 7 }, 'venue is not a string'],
  [{ ...record, performers: 'Band' }, 'performers is not a list of strings'],
  [{ ...record, performers: [1] }, 'performers is not a list of strings'],
  [{ ...record, ticket_links: 'x' }, 'ticket_links is not a list'],
  [{ ...record, performers: [] }, NO_LINEUP],
  [{ ...record, performers: undefined, date_start: null }, NO_LINEUP], // announced early, not refused
  [{ ...record, city: ' ' }, 'no city'],
  [{ ...record, country: '' }, 'no country'],
  [{ ...record, date_start: null }, 'date_start: no date'],
  [{ ...record, date_start: '2027-02-30' }, "date_start: '2027-02-30' is not a day (YYYY-MM-DD)"],
];
for (const [value, want] of cases) same(problemOf(value), want, `${JSON.stringify(value)?.slice(0, 60)}: ${want}`);
same([' ', '', null, undefined, '\x85', 'a'].map(given), [null, null, null, null, null, 'a'], 'a blank text says nothing');

console.log('— most of a page without lineups (#81) —');
const page = (bare: number, full: number) => [...Array(bare).fill({ performers: [] }), ...Array(full).fill(record)];
for (const [bare, full, want] of [[1, 0, false], [9, 0, false], [5, 5, false], [6, 4, true], [13, 12, true], [12, 13, false]] as const)
  same(lineupsMissing(page(bare, full)), want, `${bare} of ${bare + full} bare: ${want}`);
same(lineupsMissing(Array(10).fill('x')), false, 'what is no object is not a bare listing');
same([wasLineupMissing({ _lineups_missing: true }), wasLineupMissing(record), wasLineupMissing(null)], [true, false, false], 'marked as part of such a page');

console.log("— stored JSON is Python's json.dumps —");
// The expected texts are what json.dumps printed
const dumps: [unknown, string][] = [
  [['A', 'B c'], '["A", "B c"]'],
  [[], '[]'],
  [['Mötley', 'Ünder', '日本', '🤘', 'a\x7fb\tc\nd"e\\f/g\x01\u2028'],
    String.raw`["M\u00f6tley", "\u00dcnder", "\u65e5\u672c", "\ud83e\udd18", "a\u007fb\tc\nd\"e\\f/g\u0001\u2028"]`],
  [[{ url: 'https://x/é?a=1&b=2', shop: { name: 'Ö', prices: [1, 2.5, null, true, false], none: {} } }, '<s>'],
    String.raw`[{"url": "https://x/\u00e9?a=1&b=2", "shop": {"name": "\u00d6", "prices": [1, 2.5, null, true, false], "none": {}}}, "<s>"]`],
];
for (const [value, want] of dumps) same(storedJson(value), want, want.slice(0, 60));

console.log('— the normalized name of a city —');
for (const [city, want] of Object.entries({
  Düsseldorf: 'Dusseldorf', İSTANBUL: 'Istanbul', 'St. Pölten': 'Saint Polten', 'Ste Foy': 'Sainte Foy', 'Lyon (Décines-Charpieu)': 'Lyon',
  '  New   York ': 'New York', "'s-Hertogenbosch": "'S-Hertogenbosch", '(Nowhere)': '(Nowhere)', Αθήνα: 'Athena',
  'Frankfurt (Oder)': 'Frankfurt (Oder)', Frankfurt: 'Frankfurt', 'Naumburg (Saale)': 'Naumburg',
})) same(normalizeCity(city), want, `${JSON.stringify(city)} → ${want}`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
