/**
 * Which place a spelling of the source means (lib/places.ts, #346), by the list that comes with the app:
 *   npx tsx tests/places.test.ts
 */
import { areTwoCities, namesOf, placeById, placeKey, placeOf, suburbOf } from '@/lib/places';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, msg: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg}\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
};
const means = (country: string, spelling: string, name: string | undefined) => eq(placeOf(country, spelling)?.name, name, `${country} "${spelling}": ${name ?? 'nobody knows'}`);

console.log('\n== one place, whatever the language ==');
for (const spelling of ['München', 'Munich', 'MUNCHEN', 'Мюнхен']) means('de', spelling, 'Munich');
for (const spelling of ['Köln', 'Koln', 'Cologne', 'Colonia']) means('de', spelling, 'Köln');
means('at', 'Wien / Vienna', 'Vienna');
means('at', 'St. Pölten', 'Sankt Pölten');
means('at', 'Saint Polten', 'Sankt Pölten');
means('ge', 'თბილისი', 'Tbilisi');
means('ge', 'Тбилиси', 'Tbilisi');
means('am', 'Երևան', 'Yerevan');

console.log('\n== several of one name ==');
means('de', 'Frankfurt', 'Frankfurt am Main');
means('de', 'Frankfurt (Oder)', 'Frankfurt (Oder)');
means('de', 'Frankfurt (Main)', 'Frankfurt am Main');
means('de', 'Halle (Saale)', 'Halle (Saale)');
means('de', 'Halle/Westfalen', 'Halle');
eq([placeOf('de', 'Halle/Westfalen')!.latitude > 52, placeOf('de', 'Halle (Saale)')!.latitude < 52], [true, true], 'and they are two places');
means('de', 'Halle', 'Halle (Saale)'); // ten times as big as the other
eq(placeOf('de', 'Halle', { latitude: 52.06, longitude: 8.36 })?.name, 'Halle (Saale)', 'wherever it was stored to be');
means('de', 'Neunkirchen', undefined);
means('de', 'Neunkirchen (no such part)', undefined);
eq(placeOf('de', 'Neunkirchen', { latitude: 49.35, longitude: 7.18 })?.inhabitants! > 40_000, true, 'the one at its stored coordinates');
eq(placeOf('fr', 'Montreuil', { latitude: 50.46, longitude: 1.76 })?.latitude! < 49, true, 'the Montreuil beside Paris, wherever it was stored to be');

eq([placeOf('de', 'Löhne', { latitude: 52.66, longitude: 8.24 })?.name, placeOf('de', 'Lohne')?.name], ['Löhne', undefined], 'Löhne is not Lohne, wherever it was stored to be');

console.log('\n== a part in brackets, a suburb, what the list does not know ==');
means('fr', 'Lyon (Villeurbanne)', 'Lyon');
means('fr', 'Lyon (Décines-Charpieu)', 'Lyon');
means('fr', 'Villeurbanne', 'Villeurbanne');
means('fr', 'Paris, France', 'Paris');
means('de', 'Testville', undefined);
means('de', '', undefined);
means('xx', 'Paris', undefined);

console.log('\n== whose suburb ==');
const cityOf = (country: string, spelling: string) => {
  const found = placeOf(country, spelling);
  return found ? suburbOf(country, found)?.name : 'no such place';
};
for (const [spelling, city] of [['Saint-Denis', 'Paris'], ['Montreuil', 'Paris'], ['Cergy', 'Paris'], ['Le Haillan', 'Bordeaux'], ['Bron', 'Lyon'], ['Roubaix', 'Lille']]) eq(cityOf('fr', spelling), city, `${spelling} is ${city}`);
for (const spelling of ['Heidelberg', 'Mainz', 'Memmingen']) eq(cityOf('de', spelling), undefined, `${spelling} stays itself`);
// Neighbouring cities stay apart: from 100,000 inhabitants a place is a suburb only within half the circle
for (const spelling of ['Bonn', 'Potsdam', 'Hagen', 'Solingen', 'Recklinghausen', 'Moers', 'Erlangen', 'Oberhausen', 'Gelsenkirchen']) eq(cityOf('de', spelling), undefined, `${spelling} stays itself`);
for (const spelling of ['Wolverhampton', 'Chesterfield']) eq(cityOf('gb', spelling), undefined, `${spelling} stays itself`);
for (const [country, spelling, city] of [['fr', 'Boulogne-Billancourt', 'Paris'], ['fr', 'Argenteuil', 'Paris'], ['de', 'Leverkusen', 'Köln'], ['de', 'Neuss', 'Düsseldorf'], ['de', 'Fürth', 'Nuremberg'], ['rs', 'Zemun', 'Belgrade'], ['es', 'Badalona', 'Barcelona'], ['gb', 'Newcastle-under-Lyme', 'Stoke-on-Trent']]) eq(cityOf(country, spelling), city, `${spelling} is ${city}`);
eq([cityOf('fr', 'Paris'), cityOf('fr', 'Bordeaux'), cityOf('de', 'Lindau')], [undefined, undefined, undefined], 'and so do a big city and a town near a border');
// Stored as one by the old rule. The owner decided on 25 December 2026: neighbours are two cities, only Tourcoing next door is Lille
const stored = (country: string, place: string, city: string) => areTwoCities(country, placeOf(country, place)!, placeOf(country, city)!);
for (const [country, place, city] of [
  ['de', 'Oberhausen', 'Düsseldorf'], ['de', 'Bochum', 'Dortmund'], ['de', 'Wiesbaden', 'Frankfurt'], ['de', 'Aschaffenburg', 'Frankfurt'], ['de', 'Zwickau', 'Chemnitz'],
  ['de', 'Halle (Saale)', 'Leipzig'], ['de', 'Krefeld', 'Düsseldorf'], ['fr', 'Aix-en-Provence', 'Marseille'], ['de', 'Hildesheim', 'Hannover'],
  ['de', 'Heidenheim', 'Ulm'], ['fr', 'Fréjus', 'Cannes'], ['de', 'Göppingen', 'Stuttgart'], ['de', 'Heidelberg', 'Mannheim'], ['de', 'Weimar', 'Erfurt'],
]) eq([stored(country, place, city), cityOf(country, place)], [true, undefined], `${place} is not ${city}`);
for (const [country, place, city] of [['fr', 'Tourcoing', 'Lille'], ['fr', 'Saint-Denis', 'Paris'], ['fr', 'Montreuil', 'Paris'], ['de', 'Leverkusen', 'Köln']]) eq(stored(country, place, city), false, `${place} stays with ${city}`);
eq(suburbOf('fr', { latitude: 48.9, longitude: 2.36 })?.name, 'Paris', 'a village the list does not know, by its coordinates');

console.log('\n== what is told about a place ==');
const lyon = placeOf('fr', 'Lyon')!;
eq([lyon.id, Math.round(lyon.latitude), Math.round(lyon.longitude), lyon.inhabitants > 400_000], [2996944, 46, 5, true], 'its number, coordinates and inhabitants');
eq([placeById('fr', 2996944)?.name, placeById('de', 2996944)], ['Lyon', undefined], 'found by its number too');
const cologne = namesOf('de', placeOf('de', 'Köln')!);
eq([['koln', 'cologne', 'colonia'].filter((name) => !cologne.includes(name)), cologne.includes('bonn'), namesOf('xx', lyon)], [[], false, []], 'and all its names, for pages in other languages');
eq(placeKey(' Ste-Foy /  St.Étienne '), 'ste foy saint etienne', 'a name as it is looked up');
// Both ends of the list
eq(placeOf('ad', 'Andorra la Vella')?.name, 'Andorra la Vella', 'the first country');
eq(placeOf('zw', 'Harare')?.name, 'Harare', 'the last one');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
