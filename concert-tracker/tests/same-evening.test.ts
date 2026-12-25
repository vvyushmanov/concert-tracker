/**
 * Which stored show a search has found (lib/sameEvening.ts, #345).
 *   npx tsx tests/same-evening.test.ts
 */
import { findEvening, type Found, type StoredShow } from '@/lib/sameEvening';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, msg: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg}\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
};

const FRANKFURT = { countryId: 1, cityId: 1, city: 'Frankfurt', at: { lat: 50.11, lon: 8.68 } };
const WIESBADEN = { countryId: 1, cityId: 2, city: 'Wiesbaden', at: { lat: 50.08, lon: 8.24 } };
const NURBURG = { countryId: 1, cityId: 3, city: 'Nürburg', at: { lat: 50.34, lon: 6.95 } };
const ANDERNACH = { countryId: 1, cityId: 4, city: 'Andernach', at: { lat: 50.44, lon: 7.4 } };
const NUREMBERG = { countryId: 1, cityId: 5, city: 'Nurnberg', at: { lat: 49.45, lon: 11.08 } };
const BERLIN = { countryId: 1, cityId: 6, city: 'Berlin', at: { lat: 52.52, lon: 13.4 } };
const PARIS = { countryId: 2, cityId: 7, city: 'Paris', at: { lat: 48.86, lon: 2.35 } };

const evening = (day: number, end = day) => ({ start: day, end });
/** A concert out of a listing: it names everybody who plays. */
const listed = (place: typeof BERLIN, days: { start: number; end: number }, venue: string, eventName: string, ...lineup: string[]): StoredShow =>
  ({ ...place, ...days, venue, eventName, lineup, wholeBill: true });
/** A concert known only from answers of a search. */
const answered = (...said: Parameters<typeof listed>): StoredShow => ({ ...listed(...said), wholeBill: false });
const found = (artist: string, place: typeof BERLIN | (Omit<typeof BERLIN, 'at'> & { at: null }), days: { start: number; end: number }, venue = '', eventName = ''): Found =>
  ({ artist, ...place, ...days, venue, eventName });
const is = (what: Found, stored: StoredShow[], want: number | null, msg: string) => eq(findEvening(what, stored), want, msg);

console.log('\n== the artist is on the bill: one evening ==');
const club = listed(FRANKFURT, evening(10), 'Schlachthof', 'Iron Fog - Tour 2027', 'iron fog', 'support act');
is(found('Iron Fog', FRANKFURT, evening(10), 'Kulturzentrum Schlachthof'), [club], 0, 'the same day and city, whatever the venue is called');
is(found('SUPPORT ACT', FRANKFURT, evening(10)), [club], 0, 'a support counts as the headliner does');
is(found('Iron Fog', WIESBADEN, evening(10), 'Schlachthof'), [club], 0, 'the next town');
is(found('Iron Fog', BERLIN, evening(10), 'SO36'), [club], 0, 'the other end of the country: one of the two is wrong, a band plays once a day');
is(found('Iron Fog', { ...BERLIN, at: null }, evening(10)), [club], 0, 'a city nobody knows the coordinates of');
is(found('Iron Fog', PARIS, evening(10)), [club], null, 'another country');
is(found('Iron Fog', FRANKFURT, evening(11), 'Schlachthof'), [club], null, 'another day');
is(found('Iron', FRANKFURT, evening(10), 'Somewhere'), [club], null, 'a part of the name is another artist');

console.log('\n== the artist plays twice that day ==');
const north = listed(BERLIN, evening(10), 'Rex', 'Iron Fog - Record Store Shows', 'iron fog');
is(found('Iron Fog', BERLIN, evening(10)), [club, north], 1, 'the city decides');
is(found('Iron Fog', WIESBADEN, evening(10)), [north, club], 1, 'then who is near');
const late = listed(FRANKFURT, evening(10), 'Batschkapp', 'Iron Fog - Tour 2027', 'iron fog');
is(found('Iron Fog', FRANKFURT, evening(10), 'Batschkapp Frankfurt'), [club, late], 1, 'in one city the venue');
is(found('Iron Fog', FRANKFURT, evening(10)), [club, late], null, 'and without one nobody can tell');
is(found('Iron Fog', PARIS, evening(10)), [club, late, north], null, 'none of them is in this country');

console.log('\n== a festival ==');
const ring = listed(ANDERNACH, evening(20, 22), 'Nürburgring', 'Rock am Ring 2027', 'big name', 'iron fog', 'other band');
const imPark = listed(NUREMBERG, evening(20, 22), 'Zeppelinfeld', 'Rock im Park 2027', 'big name', 'iron fog', 'other band');
is(found('Iron Fog', NURBURG, evening(21), 'Nürburgring', 'Rock am Ring'), [ring, imPark], 0, 'the day within it, and near');
is(found('Iron Fog', { ...NUREMBERG, city: 'Nürnberg' }, evening(20)), [ring, imPark], 1, 'of two on the same days, the one in its city');
is(found('Iron Fog', { ...NURBURG, at: null }, evening(21), 'Nürburgring', 'Rock am Ring'), [ring, imPark], 0, 'far off, but of the same name');
is(found('Iron Fog', BERLIN, evening(21), 'SO36', 'Iron Fog - Tour 2027'), [ring, imPark], null, 'a club on a day of the festival is a show of its own');
is(found('Iron Fog', BERLIN, evening(21), 'SO36', 'Iron Fog + Other Band'), [ring], null, 'though its support plays the festival too');
is(found('Iron Fog', BERLIN, evening(23)), [ring], null, 'the day after');

console.log('\n== the artist is not on the bill ==');
const co = listed(BERLIN, evening(30), 'Columbiahalle', 'Iron Fog & Old Moon - Tour 2027', 'old moon');
is(found('Iron Fog', BERLIN, evening(30), 'Columbiahalle', 'Tour'), [co], 0, 'but in the name of the event');
is(found('Old Moon Rising', BERLIN, evening(30), 'Lido', 'Old Moon Rising'), [co], null, 'a longer name that begins like it is another artist');
is(found('Third Band', BERLIN, evening(30), 'Columbiahalle', 'Old Moon and guests'), [co], 0, 'the answer names somebody who is on it');
is(found('Third Band', BERLIN, evening(30), 'Columbiahalle', 'Third Band - Tour 2027'), [co], null, 'a listing would name them: another show in the same house');
is(found('Third Band', BERLIN, evening(30), 'Columbiahalle', 'Third Band - Tour 2027'), [answered(BERLIN, evening(30), 'Columbiahalle Berlin', '', 'old moon')], 0,
  'an answer names only the one who was asked about: the house is enough');
is(found('Third Band', BERLIN, evening(30), 'Berlin Arena', 'Tour 2027'), [answered(BERLIN, evening(30), 'Uber Arena, Berlin', 'World Tour 2027', 'old moon')], null,
  'words that every house and tour has say nothing');
is(found('Third Band', FRANKFURT, evening(30), 'Columbiahalle'), [answered(BERLIN, evening(30), 'Columbiahalle', '', 'old moon')], null, 'in another city it is another house');
is(found('Third Band', BERLIN, evening(30), 'Columbiahalle'), [
  answered(BERLIN, evening(30), 'Columbiahalle', '', 'old moon'), answered(BERLIN, evening(30), 'Columbiahalle', '', 'other band')], null, 'two that are as much alike: nobody can tell');
is(found('Third Band', BERLIN, evening(30)), [], null, 'nothing is stored that day');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
