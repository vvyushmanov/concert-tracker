/**
 * One city for a place and its suburbs (#346): what a new spelling gets (lib/ingest/city.ts), and what is put right
 * of the stored ones (lib/regroup.ts). Needs a test database (tools/test-db.sh):
 *   npx tsx tests/city-groups.test.ts
 */
import './require-test-db';
import { pointOfCity } from '@/lib/cityGroups';
import { cityOf, sameTown } from '@/lib/ingest/city';
import { prisma } from '@/lib/prisma';
import { planRegroup, regroup, storedCities, type Plan, type Stored } from '@/lib/regroup';
import { readStays, storeStays } from '@/lib/trips/stays';
import { readTickets, storeTickets, type Ticket } from '@/lib/trips/tickets';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, msg: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg}\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
};

/** country, city's name → its spellings, each with where it is stored to be. */
type Cities = [string, string, [string, number?, number?][]][];
const BEFORE: Cities = [
  // Whatever was stored near: a small town has a big one in its group
  ['fr', 'Libourne', [['Libourne', 44.915, -0.243], ['Le Haillan', 44.87, -0.68], ['Bordeaux', 44.84, -0.58], ['Bordeaux (Cenon)', 44.855, -0.532]]],
  // Montreuil by Paris, with the coordinates of the one by the sea
  ['fr', 'Boulogne-Sur-Mer', [['Boulogne-sur-Mer', 50.725, 1.614], ['Montreuil', 50.464, 1.763]]],
  ['fr', 'Bron', [['Bron', 45.738, 4.913]]],
  ['fr', 'Lyon', [['Lyon', 45.758, 4.835]]],
  // Next door, and so it stays there
  ['fr', 'Lille', [['Lille', 50.633, 3.058], ['Tourcoing', 50.724, 3.161]]],
  ['fr', 'Roubaix', [['Roubaix', 50.694, 3.174]]],
  // Two cities that were one by the old rule
  ['de', 'Dusseldorf', [['Düsseldorf', 51.222, 6.776], ['Oberhausen', 51.473, 6.881]]],
  ['de', 'Munchen', [['München', 48.137, 11.575]]],
  ['de', 'Munich', [['Munich', 48.137, 11.575]]],
  // One joins Frankfurt, another leaves it
  ['de', 'Offenbach', [['Offenbach', 50.101, 8.766]]],
  ['de', 'Frankfurt', [['Frankfurt', 50.115, 8.684], ['Frankfurt (Oder)', 50.115, 8.684], ['Wiesbaden', 50.083, 8.24]]],
  // Another country's city
  ['de', 'Saint Gallen', [['Lindau', 47.546, 9.684]]],
];

function rows(cities: Cities): Stored {
  const codes = new Map([[1, 'fr'], [2, 'de']]);
  const stored: Stored = { codes, cities: [], mappings: [] };
  for (const [code, name, spellings] of cities) {
    const countryId = code === 'fr' ? 1 : 2;
    const cityId = stored.cities.push({ id: stored.cities.length + 1, name, countryId, geonameId: null });
    for (const [spelling, latitude = null, longitude = null] of spellings) {
      stored.mappings.push({ id: stored.mappings.length + 1, spelling, countryId, cityId, latitude, longitude, source: 'geocoded', geonameId: null, concerts: 1 });
    }
  }
  return stored;
}
const movesOf = (plan: Plan, ours: (spelling: string) => boolean = () => true) =>
  plan.changes.flatMap((c) => c.moves.filter((m) => ours(m.spelling)).map((m) => `${m.spelling}: ${m.from} → ${c.name} (${m.kind})`)).sort();

function thePlan() {
  console.log('\n== what would change ==');
  const plan = planRegroup(rows(BEFORE));
  eq(movesOf(plan), [
    'Bordeaux (Cenon): Libourne → Bordeaux (alone)',
    'Bordeaux: Libourne → Bordeaux (alone)',
    'Bron: Bron → Lyon (joins)',
    'Frankfurt (Oder): Frankfurt → Frankfurt (Oder) (alone)',
    'Le Haillan: Libourne → Bordeaux (repaired)',
    'Lindau: Saint Gallen → Lindau (alone)',
    'Montreuil: Boulogne-Sur-Mer → Paris (repaired)',
    'München: Munchen → Munich (merged)',
    'Oberhausen: Dusseldorf → Oberhausen (alone)',
    'Offenbach: Offenbach → Frankfurt (joins)',
    'Roubaix: Roubaix → Lille (joins)',
    'Wiesbaden: Frankfurt → Wiesbaden (alone)',
  ], 'the moves; Libourne, Tourcoing with Lille and Frankfurt stay');
  const turn = (spelling: string) => plan.changes.findIndex((c) => c.moves.some((m) => m.spelling === spelling));
  eq(turn('Wiesbaden') < turn('Offenbach') && turn('Frankfurt (Oder)') < turn('Offenbach'), true, 'what leaves a city goes before what joins it');
  eq(plan.corrections.map((c) => c.spelling), ['Montreuil', 'Frankfurt (Oder)'], 'the coordinates of another place');
  eq(plan.left, [], 'nothing the list does not know');
}

const COUNTRY = { fr: 'France', de: 'Germany' } as const;
const groupOf = async (spelling: string, code: keyof typeof COUNTRY = 'fr') =>
  (await prisma.cityMapping.findFirst({ where: { originalCity: spelling, countryObj: { code } }, include: { cityNormalized: true } }))?.cityNormalized.normalizedCity;
const store = (spelling: string, code: keyof typeof COUNTRY = 'fr') => prisma.$transaction((tx) => cityOf(tx, spelling, COUNTRY[code], []));

async function newSpellings() {
  console.log('\n== a new spelling ==');
  const denis = await store('Saint-Denis');
  eq([await groupOf('Saint-Denis'), await groupOf('Paris'), denis.source, denis.latitude! > 48.9], ['Paris', 'Paris', 'geonames', true], 'a suburb: the city is made, with its own spelling; its own coordinates');
  await store('Cergy');
  await store('Villeurbanne');
  eq([await groupOf('Cergy'), await groupOf('Villeurbanne'), await groupOf('Lyon')], ['Paris', 'Lyon', 'Lyon'], 'suburbs');
  eq((await store('Saint-Denis')).id, denis.id, 'a known spelling stays as it is');
  await store('München', 'de');
  await store('Munich', 'de');
  await store('Мюнхен', 'de');
  eq([await groupOf('München', 'de'), await groupOf('Munich', 'de'), await groupOf('Мюнхен', 'de')], ['Munich', 'Munich', 'Munich'], 'one city in every language');
  await store('Frankfurt', 'de');
  await store('Frankfurt (Oder)', 'de');
  eq([await groupOf('Frankfurt', 'de'), await groupOf('Frankfurt (Oder)', 'de')], ['Frankfurt am Main', 'Frankfurt (Oder)'], 'two Frankfurts');
  const unknown = await store('Testville-sur-Test');
  eq([await groupOf('Testville-sur-Test'), unknown.latitude, unknown.geonameId], ['Testville-Sur-Test', null, null], 'what the list does not know, as before');

  // Another spelling of the place is in a city by the groups of before: it goes there too, unless these are two cities
  const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { code: 'de' } });
  const stamps = { createdAt: 1, updatedAt: 1 };
  const old = await prisma.cityNormalized.create({ data: { normalizedCity: 'Dusseldorf', countryId, ...stamps } });
  await prisma.cityMapping.create({ data: { originalCity: 'Oberhausen', countryId, cityNormalizedId: old.id, latitude: 51.473, longitude: 6.881, source: 'geocoded', ...stamps } });
  const { id: france } = await prisma.country.findUniqueOrThrow({ where: { code: 'fr' } });
  const lille = await prisma.cityNormalized.create({ data: { normalizedCity: 'Lille', countryId: france, ...stamps } });
  await prisma.cityMapping.create({ data: { originalCity: 'Tourcoing', countryId: france, cityNormalizedId: lille.id, latitude: 50.724, longitude: 3.161, source: 'geocoded', ...stamps } });
  await store('Tourcoing (Nord)');
  await store('Oberhausen (Rheinland)', 'de');
  eq([await groupOf('Tourcoing (Nord)'), await groupOf('Oberhausen (Rheinland)', 'de')], ['Lille', 'Oberhausen'], 'the city another spelling of the place has, but not a neighbour of the old rule');

  // Two places that are one name without the dots, and only one of them is stored
  const lohne = await prisma.cityNormalized.create({ data: { normalizedCity: 'Lohne', countryId, ...stamps } });
  await prisma.cityMapping.create({ data: { originalCity: 'Lohne', countryId, cityNormalizedId: lohne.id, latitude: 52.667, longitude: 8.238, source: 'geocoded', ...stamps } });
  const loehne = await store('Löhne', 'de');
  eq([loehne.cityNormalizedId === lohne.id, (await prisma.cityNormalized.findUniqueOrThrow({ where: { id: lohne.id } })).geonameId], [false, null], 'a city of the same letters elsewhere is not it');

  // The trains to Lille don't go to Tourcoing, though that was stored first
  await prisma.cityNormalized.update({ where: { id: lille.id }, data: { geonameId: 2998324 } });
  const own = await store('Lille');
  const at = await pointOfCity(lille.id);
  eq([own.cityNormalizedId === lille.id, at?.lat, at?.lon], [true, own.latitude, own.longitude], 'a city is where its own spelling is');
  const paris = await store('Paris');
  const cergy = await store('Cergy');
  eq([sameTown(paris, cergy), sameTown(paris, paris), sameTown({ ...paris, geonameId: null }, cergy)], [false, true, true], 'its suburb is another town; not known which, the same city is enough');
}

async function applied() {
  console.log('\n== applied ==');
  const stamps = { createdAt: 1, updatedAt: 1 };
  for (const [code, name, spellings] of BEFORE) {
    const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { code } });
    const city = await prisma.cityNormalized.create({ data: { normalizedCity: name, countryId, ...stamps } });
    for (const [originalCity, latitude, longitude] of spellings) {
      await prisma.cityMapping.create({ data: { originalCity, countryId, cityNormalizedId: city.id, latitude, longitude, source: 'geocoded', ...stamps } });
    }
  }
  const trips = await savedTrips();
  const plan = planRegroup(await storedCities());
  // All but Bron's: what nobody has seen stays
  const keys = [...plan.changes, ...plan.corrections].map((c) => c.key);
  const bron = plan.changes.find((c) => c.moves.some((m) => m.spelling === 'Bron'))!;
  eq((await regroup(keys.filter((k) => k !== bron.key)))?.outcome, 'PARTIAL', 'what was not shown waits');
  eq([await groupOf('Bron'), await groupOf('Roubaix'), await groupOf('Montreuil')], ['Bron', 'Lille', 'Paris'], 'the rest is done');
  eq((await regroup(planRegroup(await storedCities()).changes.map((c) => c.key)))?.outcome, 'DONE', 'and then that one');
  eq([await groupOf('Bron'), await groupOf('Le Haillan'), await groupOf('Bordeaux'), await groupOf('Libourne'), await groupOf('Oberhausen', 'de'), await groupOf('München', 'de'), await groupOf('Lindau', 'de')],
    ['Lyon', 'Bordeaux', 'Bordeaux', 'Libourne', 'Oberhausen', 'Munich', 'Lindau'], 'each where it belongs');
  const montreuil = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: 'Montreuil' }, include: { cityNormalized: true } });
  eq([montreuil.latitude! < 49, montreuil.cityNormalized.geonameId, montreuil.geonameId !== null], [true, 2988507, true], 'its own coordinates, its place, and the city’s');
  eq(await prisma.cityNormalized.count({ where: { normalizedCity: { in: ['Munchen', 'Boulogne-Sur-Mer Nord', 'Saint Gallen', 'Roubaix', 'Bron'] } } }), 0, 'a city without spellings is gone');
  const again = planRegroup(await storedCities());
  eq([again.changes, again.corrections, again.spellings, again.named, again.emptied], [[], [], [], [], []], 'a second plan has nothing to do');
  eq((await regroup(keys))?.outcome, 'DONE', 'and the old list changes nothing');
  await trips();
}

const DAY = 86400;
const P = '__test_cities_';
/** Trips through cities that are regrouped, each with tickets. → what is left of them afterwards. */
async function savedTrips(): Promise<() => Promise<void>> {
  const out = Date.UTC(2037, 2, 10) / 1000;
  const stamps = { createdAt: 1, updatedAt: 1 };
  const spelled = async (city: string) => prisma.cityMapping.findFirstOrThrow({ where: { originalCity: city }, orderBy: { id: 'desc' } });
  const idOf = async (city: string) => (await spelled(city)).cityNormalizedId;
  const { id: userId } = await prisma.user.create({ data: { username: P, hashedPassword: '', ...stamps } });
  const save = async (name: string, stops: [string, number][], tickets: Ticket[], key: string, nights: [number, number, number][] = []) => {
    const concerts = [];
    for (const [city, day] of stops) {
      const { id: cityMappingId, countryId } = await spelled(city);
      const { id } = await prisma.concert.create({ data: { eventName: P, eventUrl: `https://site.example/${P}${name}-${day}.html`, dateStart: out + day * DAY, dateEnd: out + day * DAY, venue: '', cityMappingId, countryId, performers: '[]', ticketLinks: '[]', ...stamps } });
      concerts.push({ concertId: id, must: false });
    }
    const looks = key ? [{ key, live: true, day: out, euros: 90, route: '' }] : [];
    return (await prisma.trip.create({ data: { userId, name, dayOut: out, dayBack: out + 9 * DAY, tickets: storeTickets(tickets), fareKey: key,
      stays: storeStays(nights.map(([city, from, to]) => ({ city, from: out + from * DAY, to: out + to * DAY, price: { amount: 80, currency: 'EUR' } }))), ...stamps, concerts: { create: concerts }, fares: { create: looks } } })).id;
  };
  const leg = (start: number | 'home', end: number | 'home', day: number) => ({ start, end, day: out + day * DAY, leaves: '10:00', arrives: '12:00', nights: 0, minutes: 120, changes: 0, from: 'A', to: 'B', lines: ['X 1'] });
  const ticket = (by: Ticket['by'], ...legs: Ticket['legs']): Ticket => ({ by, legs, euros: 50, name: null, link: null });
  const key = (first: number, a: number, last: number, b: number) => `${out / DAY}:${out / DAY + 9}:${first}:${out / DAY + a}:${last}:${out / DAY + b} LIS+OPO`;

  // Bordeaux and Libourne are one city, and will be two
  const [libourne, munchen, lille, roubaix] = [await idOf('Libourne'), await idOf('München'), await idOf('Lille'), await idOf('Roubaix')];
  const split = await save('split', [['Bordeaux', 1], ['Libourne', 3], ['München', 6]],
    [ticket('air', leg('home', libourne, 0), leg(munchen, 'home', 9)), ticket('land', leg(libourne, munchen, 5))], key(libourne, 1, munchen, 6), [[libourne, 0, 2], [libourne, 2, 5], [munchen, 5, 9]]);
  // Roubaix and Lille are two, and will be one
  const joined = await save('joined', [['Roubaix', 1], ['Lille', 3]], [ticket('air', leg('home', roubaix, 0), leg(lille, 'home', 9)), ticket('land', leg(roubaix, lille, 2))], key(roubaix, 1, lille, 3));
  // Offenbach joins Frankfurt, which Wiesbaden leaves: still two cities, in the end
  const [offenbach, frankfurt] = [await idOf('Offenbach'), await idOf('Wiesbaden')];
  const halfway = await save('halfway', [['Offenbach', 1], ['Wiesbaden', 3]], [ticket('air', leg('home', offenbach, 0), leg(frankfurt, 'home', 9)), ticket('land', leg(offenbach, frankfurt, 2))], key(offenbach, 1, frankfurt, 3));
  const bare = await save('bare', [['München', 2]], [], '');

  return async () => {
    const kept = async (id: number) => {
      const t = await prisma.trip.findUniqueOrThrow({ where: { id }, include: { fares: true } });
      return [readTickets(t.tickets).map((x) => x.legs.map((l) => [l.start, l.end])), t.fareKey, t.fares.map((f) => f.key), t.version > 1];
    };
    const [bordeaux, munich] = [await idOf('Bordeaux'), await idOf('München')];
    const flights = key(bordeaux, 1, munich, 6);
    eq([bordeaux !== libourne, munich !== munchen], [true, true], 'the cities of a saved trip have other numbers');
    eq(await kept(split), [[[['home', bordeaux], [munich, 'home']], [[libourne, munich]]], flights, [flights], true], 'its tickets and the prices of its flights follow, each to the right half');
    eq(readStays((await prisma.trip.findUniqueOrThrow({ where: { id: split } })).stays).map((s) => s.city), [bordeaux, libourne, munich], 'and what was paid for housing');
    const there = key(lille, 1, lille, 3);
    eq(await kept(joined), [[[['home', lille], [lille, 'home']]], there, [there], true], 'between a suburb and its city there is no way any more');
    const wiesbaden = await idOf('Wiesbaden');
    const ways = key(frankfurt, 1, wiesbaden, 3);
    eq(await kept(halfway), [[[['home', frankfurt], [wiesbaden, 'home']], [[frankfurt, wiesbaden]]], ways, [ways], true], 'nor is a ticket lost between two that are never one city');
    eq(await kept(bare), [[], '', [], true], 'a trip without tickets is another version, too: an open page has the old numbers');
  };
}

/** What this test stores is taken out again. */
async function clean(since: { mapping: number; city: number }) {
  await prisma.user.deleteMany({ where: { username: P } }); // trips cascade
  await prisma.concert.deleteMany({ where: { eventName: P } });
  await prisma.cityMapping.deleteMany({ where: { id: { gt: since.mapping } } });
  await prisma.cityNormalized.deleteMany({ where: { id: { gt: since.city } } });
  await prisma.jobRun.deleteMany({ where: { job: 'cities' } });
}

async function main() {
  thePlan();
  const since = {
    mapping: (await prisma.cityMapping.aggregate({ _max: { id: true } }))._max.id ?? 0,
    city: (await prisma.cityNormalized.aggregate({ _max: { id: true } }))._max.id ?? 0,
  };
  const now = Math.floor(Date.now() / 1000);
  for (const [code, name] of Object.entries(COUNTRY)) {
    await prisma.country.upsert({ where: { code }, update: {}, create: { code, name, createdAt: now, updatedAt: now } });
  }
  try {
    await newSpellings();
    await clean(since);
    await applied();
  } finally {
    await clean(since);
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main();
