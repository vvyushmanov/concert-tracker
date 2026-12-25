/**
 * Make concert-tracker/lib/places.tsv.gz anew: the places the app knows the names of (#346), from GeoNames' dump
 * (https://download.geonames.org/export/dump/cities1000.zip, CC BY 4.0). Its format: lib/places.ts.
 *
 *     cd concert-tracker && npx tsx ../tools/places.ts <path to cities1000.txt>
 */
import { readFileSync, writeFileSync } from 'fs';
import { gzipSync } from 'zlib';
import { placeKey, PLACES_FILE } from '../concert-tracker/lib/places';

/** Parts of a city, and places that are gone. */
const LEFT_OUT = ['PPLX', 'PPLH', 'PPLQ', 'PPLW'];
/** Counted with its whole district: 125,000 people for a village beside Ramsgate, which would be its suburb. */
const MISCOUNTED = ['2638703']; // Saint Peters, Kent
const SMALLEST = 1000;
/** Other names, only of places this big: the small ones have few that anybody writes. */
const OTHER_NAMES_FROM = 5000;

const source = process.argv[2];
if (!source) throw new Error('npx tsx ../tools/places.ts <path to cities1000.txt>');

const places = readFileSync(source, 'utf8').split('\n').map((line) => line.split('\t'))
  .filter((c) => c.length > 14 && !LEFT_OUT.includes(c[7]) && !MISCOUNTED.includes(c[0]) && Number(c[14]) >= SMALLEST)
  .map((c) => ({ c, country: c[8].toLowerCase() }))
  // By country, then number: lib/places.ts finds one by both
  .sort((a, b) => (a.country < b.country ? -1 : a.country > b.country ? 1 : Number(a.c[0]) - Number(b.c[0])));

const names = new Map<string, number[]>();
places.forEach(({ c, country }, n) => {
  const [, name, ascii, others] = c;
  const keys = new Set([name, ascii].map(placeKey).filter(Boolean));
  if (Number(c[14]) >= OTHER_NAMES_FROM) {
    for (const key of others.split(',').filter((x) => !/\d/.test(x)).map(placeKey)) if ([...key].length > 2) keys.add(key);
  }
  for (const key of keys) {
    const line = `${country} ${key}`;
    names.get(line)?.push(n) ?? names.set(line, [n]);
  }
});

const text = [
  String(places.length),
  ...places.map(({ c, country }) => [country, c[0], c[1], c[14], Number(c[4]).toFixed(3), Number(c[5]).toFixed(3)].join('\t')),
  ...[...names].map(([key, ids]) => ({ key: Buffer.from(key), line: `${key}\t${ids.join()}` }))
    .sort((a, b) => Buffer.compare(a.key, b.key)).map((n) => n.line),
].join('\n') + '\n';

const packed = gzipSync(text, { level: 9 });
packed.writeUInt32LE(0, 4); // no time of packing: the same list is the same file
packed[9] = 3;
writeFileSync(PLACES_FILE, packed);
console.log(`${places.length} places, ${names.size} names, ${(text.length / 1e6).toFixed(1)} MB, packed ${(packed.length / 1e6).toFixed(2)} MB`);
