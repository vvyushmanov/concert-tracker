/**
 * Unit test for what the ingest asks of a record before any database work: lib/ingest/record.ts and
 * normalizeCity() of lib/ingest/city.ts.
 *   npx tsx tests/ingest-record.test.ts
 */
import { normalizeCity } from '@/lib/ingest/city';
import { fitted, given, lineupsMissing, NO_LINEUP, parseDay, problemOf, storedJson, wasLineupMissing } from '@/lib/ingest/record';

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
const record = { event_url: 'https://en.concerts-metal.com/concert_-_x-1.html', performers: ['A'], city: 'Berlin', country: 'Germany', date_start: '2027-03-15' };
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
  [{ ...record, city: 'x'.repeat(256) }, 'city longer than 255 characters'],
  [{ ...record, city: '🤘'.repeat(255) }, null], // the column counts characters
  [{ ...record, date_start: null }, 'date_start: no date'],
  [{ ...record, date_start: '2027-02-30' }, "date_start: '2027-02-30' is not a day (YYYY-MM-DD)"],
  [{ ...record, artist: 'A', event_url: 'https://a.example/', claim: 7, tell_since: null }, null],
  [{ ...record, artist: 'A', event_url: 'https://a.example/', claim: '7' }, 'claim or tell_since is no number'],
];
for (const [value, want] of cases) same(problemOf(value), want, `${JSON.stringify(value)?.slice(0, 60)}: ${want}`);
same([' ', '', null, undefined, '\x85', 'a'].map(given), [null, null, null, null, null, 'a'], 'a blank text says nothing');

console.log('— texts longer than their column (#274) —');
const fits = {
  ...record, event_name: '🤘'.repeat(500), venue: 'v'.repeat(500), postal_code: '1'.repeat(20), performers: ['A', '🤘'.repeat(255)],
  image_url: 'i'.repeat(500), organizer: 'o'.repeat(255), organizer_url: 'u'.repeat(500),
};
same(fitted(fits), { record: fits, notes: [] }, 'what just fits stays as it is');
same(fitted({ ...record, venue: null, organizer: '' }), { record: { ...record, venue: null, organizer: '' }, notes: [] }, 'so does what is not given');
same(fitted({ ...fits, postal_code: '1'.repeat(21), image_url: 'i'.repeat(501), organizer_url: 'u'.repeat(501) }), {
  record: { ...fits, postal_code: null, image_url: null, organizer_url: null },
  notes: ['postal_code is longer than 20 characters, left out', 'image_url is longer than 500 characters, left out', 'organizer_url is longer than 500 characters, left out'],
}, 'half a postal code or address is none');
same(fitted({ ...fits, organizer: 'o'.repeat(256) }), {
  record: { ...fits, organizer: null, organizer_url: null }, notes: ['organizer is longer than 255 characters, left out'],
}, "an organizer goes with the link: it isn't that of the one who is stored");
same(fitted({ ...fits, event_name: `${'e'.repeat(499)}🤘🤘`, venue: 'v'.repeat(501), performers: ['A', `${'p'.repeat(254)}🤘!`] }), {
  record: { ...fits, event_name: `${'e'.repeat(499)}🤘`, venue: 'v'.repeat(500), performers: ['A', `${'p'.repeat(254)}🤘`] },
  notes: ['event_name is cut to 500 characters', 'venue is cut to 500 characters', '1 performer(s) cut to 255 characters'],
}, 'names are cut, never in the middle of a character');

console.log('— most of a page without lineups (#81) —');
const page = (bare: number, full: number) => [...Array(bare).fill({ performers: [] }), ...Array(full).fill(record)];
for (const [bare, full, want] of [[1, 0, false], [9, 0, false], [5, 5, false], [6, 4, true], [13, 12, true], [12, 13, false]] as const)
  same(lineupsMissing(page(bare, full)), want, `${bare} of ${bare + full} bare: ${want}`);
same(lineupsMissing(Array(10).fill('x')), false, 'what is no object is not a bare listing');
same([wasLineupMissing({ _lineups_missing: true }), wasLineupMissing(record), wasLineupMissing(null)], [true, false, false], 'marked as part of such a page');

console.log("— JSON as it is stored —");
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
