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

const FRANKFURT = { countryId: 1, cityId: 1, cityNames: ['Frankfurt'], at: { lat: 50.11, lon: 8.68 } };
const WIESBADEN = { countryId: 1, cityId: 2, cityNames: ['Wiesbaden'], at: { lat: 50.08, lon: 8.24 } };
const NURBURG = { countryId: 1, cityId: 3, cityNames: ['Nürburg'], at: { lat: 50.34, lon: 6.95 } };
const ANDERNACH = { countryId: 1, cityId: 4, cityNames: ['Andernach'], at: { lat: 50.44, lon: 7.4 } };
const NUREMBERG = { countryId: 1, cityId: 5, cityNames: ['Nurnberg', 'Nürnberg', 'Nuremberg'], at: { lat: 49.45, lon: 11.08 } };
const BERLIN = { countryId: 1, cityId: 6, cityNames: ['Berlin'], at: { lat: 52.52, lon: 13.4 } };
const PARIS = { countryId: 2, cityId: 7, cityNames: ['Paris'], at: { lat: 48.86, lon: 2.35 } };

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
is(found('Iron Fog', FRANKFURT, evening(10), 'Batschkapp', 'Iron Fog - Tour 2027'), [club, late], 1, 'the venue, also when both events are called the same');
is(found('Iron Fog', FRANKFURT, evening(10)), [club, late], null, 'and without one nobody can tell');
is(found('Iron Fog', PARIS, evening(10)), [club, late, north], null, 'none of them is in this country');

console.log('\n== two evenings in one hall ==');
const night = (day: number, place = FRANKFURT) => listed(place, evening(day), 'Festhalle', 'Iron Fog - Tour 2027', 'iron fog');
is(found('Iron Fog', FRANKFURT, evening(10, 11), 'Festhalle'), [night(11), night(10)], 1, 'one line on their page, two listings: it is the first');
is(found('Iron Fog', WIESBADEN, evening(10, 11), 'Festhalle'), [night(10), night(11)], 0, 'also when the hall is in the next town for one of them');
is(found('Iron Fog', FRANKFURT, evening(10, 11)), [night(10), { ...night(10), venue: 'Batschkapp' }, night(11)], null, 'not when they play twice on one of the days');
is(found('Iron Fog', FRANKFURT, evening(10, 12), 'Festhalle'), [night(10), listed(FRANKFURT, evening(11, 12), 'Festhalle', 'Iron Fog - Tour 2027', 'iron fog')], null, 'nor when one of them lasts longer');
is(found('Iron Fog', BERLIN, evening(10, 11), 'SO36'), [night(10), night(11)], null, 'nor at the other end of the country');

console.log('\n== a festival ==');
const ring = listed(ANDERNACH, evening(20, 22), 'Nürburgring', 'Rock am Ring 2027', 'big name', 'iron fog', 'other band');
const imPark = listed(NUREMBERG, evening(20, 22), 'Zeppelinfeld', 'Rock im Park 2027', 'big name', 'iron fog', 'other band');
is(found('Iron Fog', NURBURG, evening(21), 'Nürburgring', 'Rock am Ring'), [ring, imPark], 0, 'the day within it, and near');
is(found('Iron Fog', NUREMBERG, evening(20)), [ring, imPark], 1, 'of two on the same days, the one in its city');
is(found('Iron Fog', { ...NURBURG, at: null }, evening(21), 'Nürburgring', 'Rock am Ring'), [ring, imPark], 0, 'far off, but of the same name');
is(found('Iron Fog', BERLIN, evening(21), 'SO36', 'Iron Fog - Tour 2027'), [ring, imPark], null, 'a club on a day of the festival is a show of its own');
is(found('Iron Fog', BERLIN, evening(21), 'SO36', 'Iron Fog + Other Band'), [ring], null, 'though its support plays the festival too');
is(found('Iron Fog', BERLIN, evening(23)), [ring], null, 'the day after');
is(found('Iron Fog', BERLIN, evening(21), '', 'Iron Fog - Tour 2027'), [listed(FRANKFURT, evening(20, 21), '', 'Iron Fog - Tour 2027', 'iron fog')], null, 'two nights elsewhere: that both are called after the artist says nothing');
is(found('Iron Fog', BERLIN, evening(21), 'Zénith de Berlin'), [listed(FRANKFURT, evening(20, 21), 'Zénith de Frankfurt', '', 'iron fog')], null, 'nor that every city has such a house');
const WACKEN = { countryId: 1, cityId: 8, cityNames: ['Wacken'], at: { lat: 54.02, lon: 9.37 } };
is(found('Late Addition', WACKEN, evening(21), 'Festival grounds', 'Wacken Open Air'), [listed(WACKEN, evening(20, 23), 'Wacken Open Air', 'Wacken Open Air 2027', 'big name')], 0, 'one that is called after its town');
is(found('Late Addition', WACKEN, evening(21), 'Wacken Open Air', 'Late Addition live'), [listed(WACKEN, evening(20, 23), '', 'Wacken Open Air 2027', 'big name')], 0, 'also where the answer takes it for the venue');
is(found('Late Addition', WACKEN, evening(21), 'Wacken Open Air'), [answered(WACKEN, evening(21), 'Wacken Open Air', 'Big Name', 'big name')], 0, 'or both do');
const RIO = { countryId: 3, cityId: 9, cityNames: ['Rio de Janeiro'], at: { lat: -22.91, lon: -43.17 } };
is(found('Late Addition', RIO, evening(21), '', 'Rock in Rio'), [listed(RIO, evening(20, 23), 'Olympic Park', 'Rock in Rio 2027', 'big name')], 0, 'and one that has only its town and "rock" in its name');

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
const other = (venue: string, eventName = '') => answered(BERLIN, evening(30), venue, eventName, 'old moon');
is(found('Third Band', BERLIN, evening(30), 'Sala Razzmatazz', 'Farewell Tour'), [other('Sala Apolo', 'Old Moon - Farewell Tour')], null, 'nor do a "sala" and a farewell');
is(found('Third Band', BERLIN, evening(30), 'Rock City'), [other('City Hall')], null, 'nor a "city"');
is(found('Third Band', BERLIN, evening(30), 'Backstage Werk'), [other('Backstage Halle')], null, 'two halls of one house');
is(found('Third Band', BERLIN, evening(30), 'The O2'), [other('the o2')], 0, 'a name of nothing but such words, when it is the very same');
is(found('Third Band', BERLIN, evening(30), 'TBA', 'Tour 2027'), [other('TBA', 'Tour 2027')], null, 'but not when it says nothing');
is(found('Third Band', NURBURG, evening(30), '', 'Night of Iron'), [{ ...answered(ANDERNACH, evening(30), '', 'Night of Iron 2027', 'old moon') }], 0, 'the same event in the next town');
is(found('Third Band', NURBURG, evening(30), '', 'Night of Iron'), [listed(ANDERNACH, evening(30), '', 'Night of Iron', 'old moon')], null, 'unless a listing there has the whole bill');
is(found('Third Band', NURBURG, evening(30), 'Kulturfabrik'), [{ ...answered(ANDERNACH, evening(30), 'Kulturfabrik', '', 'old moon') }], null, 'but a house of the same name there is another one');
is(found('Third Band', BERLIN, evening(30), 'Backstage'), [other('Backstage Halle')], 0, 'the house, and one of its halls');
is(found('Third Band', { ...BERLIN, cityNames: ['Munich', 'München'] }, evening(30), 'Muffathalle München'), [{ ...other('München'), cityNames: ['Munich', 'München'] }], null, 'the city in its own language is no house');
is(found('Third Band', BERLIN, evening(30), 'Berlin'), [other('Berlin')], null, 'nor is it in any other');
is(found('Third Band', BERLIN, evening(30), 'Le Zénith'), [other('Zénith de Berlin')], 0, 'a house with nothing but a common word and the city in its name');
is(found('Third Band', BERLIN, evening(30), 'Rock Club'), [other('Live Club')], null, 'two clubs, each with a common word of its own');
is(found('Third Band', BERLIN, evening(30), 'Live Club'), [other('Live Club Berlin')], 0, 'and one of them, called the same');
is(found('Third Band', BERLIN, evening(30), 'Columbiahalle'), [
  answered(BERLIN, evening(30), 'Columbiahalle', 'Old Moon - Live at Columbiahalle', 'old moon'), answered(BERLIN, evening(30), 'Columbiahalle', '', 'other band')], null, 'a house that is named twice is one likeness');
is(found('Third Band', BERLIN, evening(30), 'SO36', 'Club Tour 2027'), [other('Lido', 'Club Tour 2027')], null, 'an event of such words is none');
is(found('Third Band', BERLIN, evening(31), 'Columbiahalle', 'Third Band - Tour 2027'), [listed(BERLIN, evening(30, 31), 'Columbiahalle', 'Old Moon', 'old moon')], null, 'two nights of one band are no festival: the house is not enough');
is(found('Third Band', BERLIN, evening(30), 'Columbiahalle', 'Third Band - Tour 2027'), [listed(BERLIN, evening(30), '', 'Old Moon - Live at Columbiahalle', 'old moon')], null,
  'the house in the name of a listed event says no more than the house');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
