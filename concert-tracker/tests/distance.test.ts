/**
 * Unit tests for the distance from home (#38). No database.
 *
 *   npx tsx tests/distance.test.ts
 */
import {
  distanceFromHome,
  distanceKm,
  flightHours,
  formatFlight,
  formatKm,
  isNear,
  isNearHours,
  kmForHours,
  parsePlace,
  shortPlace,
} from '@/lib/distance';
import { parsePlacesResult } from '@/lib/placeSearch';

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

const lisbon = { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 };

console.log('\ndistance');
const warsaw = distanceKm(lisbon, { lat: 52.2297, lon: 21.0122 });
eq(warsaw > 2700 && warsaw < 2800, true, `Lisbon to Warsaw is about 2,750 km (got ${Math.round(warsaw)})`);
eq(Math.round(distanceKm({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 })), 111, 'across the date line');
eq(Math.round(distanceKm({ lat: 90, lon: 0 }, { lat: -90, lon: 0 })), 20015, 'pole to pole');
eq(distanceFromHome(lisbon, { latitude: 38.7223, longitude: -9.1393 }), 0, 'the home city: 0');
eq(distanceFromHome(lisbon, { latitude: 0, longitude: 0 }) !== null, true, '0°, 0° is a place');
eq(distanceFromHome(lisbon, { latitude: null, longitude: null }), null, 'a city without coordinates: null');
eq(distanceFromHome(null, { latitude: 1, longitude: 1 }), null, 'no home: null');

console.log('\nflight time and wording');
eq(flightHours(700), 1.75, '0.75 h + km / 700');
eq([formatKm(2690), formatFlight(2690)], ['2,690 km', '4.6 h'], 'far: km and hours');
eq([formatKm(149), formatFlight(149)], ['149 km', null], 'nobody flies 149 km');
eq(formatFlight(150), '1.0 h', 'from 150 km on, a flight time');
eq(formatKm(9), 'Home city', 'under 10 km: the home city');
eq(shortPlace({ name: 'Paris, Texas, United States', lat: 0, lon: 0 }), 'Paris', 'the city alone');

console.log('\ncloser to home');
eq(Math.round(kmForHours(4)), 2275, '4 h is about 2,300 km');
eq([isNear(2275, 4), isNear(2310, 4), isNear(3010, 5), isNear(2312, 4), isNear(null, 4), isNear(0, 2)], [true, true, true, false, false, true], 'what reads "4.0 h" is within 4 h; unknown is not near');
eq([isNearHours(4), isNearHours(7), isNearHours('4'), isNearHours(NaN)], [true, false, false, false], 'only the offered thresholds');

console.log('\nparsePlace: what the browser or the settings hold');
eq(parsePlace({ name: ' Lisbon ', lat: 38.7, lon: -9.1, extra: 1 }), { name: 'Lisbon', lat: 38.7, lon: -9.1 }, 'trimmed, extra keys dropped');
for (const [v, why] of [
  [null, 'null'],
  ['Lisbon', 'a string'],
  [{ name: '', lat: 1, lon: 1 }, 'no name'],
  [{ name: 'x', lat: '1', lon: 1 }, 'lat as text'],
  [{ name: 'x', lat: 91, lon: 1 }, 'lat out of range'],
  [{ name: 'x', lat: 1, lon: -181 }, 'lon out of range'],
  [{ name: 'x', lat: NaN, lon: 1 }, 'NaN'],
  [{ name: 'x'.repeat(201), lat: 1, lon: 1 }, 'a very long name'],
] as const) {
  eq(parsePlace(v), null, `rejected: ${why}`);
}

console.log('\nparsePlacesResult: the script answers in one line');
eq(
  parsePlacesResult('INFO x\nPLACES_RESULT {"outcome":"found","places":[{"name":"Lisbon, Portugal","lat":38.7,"lon":-9.1},{"name":"bad"}]}\n'),
  { outcome: 'found', places: [{ name: 'Lisbon, Portugal', lat: 38.7, lon: -9.1 }] },
  'the line among others; a malformed place is dropped'
);
eq(parsePlacesResult('PLACES_RESULT {"outcome":"paused","places":[],"until":1}'), { outcome: 'paused', places: [] }, 'paused');
eq(parsePlacesResult('Traceback (most recent call last):'), null, 'no line: null');
eq(parsePlacesResult('PLACES_RESULT {"outcome":'), null, 'a cut line: null');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
