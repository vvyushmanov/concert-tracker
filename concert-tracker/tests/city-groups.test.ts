/**
 * One city for a place and its suburbs (#346): what a new spelling gets (lib/ingest/city.ts), and what is put right
 * of the stored ones (lib/regroup.ts). Needs a test database (tools/test-db.sh):
 *   npx tsx tests/city-groups.test.ts
 */
import './require-test-db';
import { cityOf } from '@/lib/ingest/city';
import { prisma } from '@/lib/prisma';
import { planRegroup, regroup, storedCities, type Plan, type Stored } from '@/lib/regroup';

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
  ['fr', 'Lille', [['Lille', 50.633, 3.058]]],
  ['fr', 'Roubaix', [['Roubaix', 50.694, 3.174]]],
  // Right, though today's rule wouldn't make it
  ['de', 'Dusseldorf', [['Düsseldorf', 51.222, 6.776], ['Oberhausen', 51.473, 6.881]]],
  ['de', 'Munchen', [['München', 48.137, 11.575]]],
  ['de', 'Munich', [['Munich', 48.137, 11.575]]],
  ['de', 'Frankfurt', [['Frankfurt', 50.115, 8.684], ['Frankfurt (Oder)', 50.115, 8.684]]],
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
    'Roubaix: Roubaix → Lille (joins)',
  ], 'the moves; Libourne, Oberhausen with Dusseldorf and Frankfurt stay');
  eq(plan.corrections.map((c) => c.spelling), ['Montreuil', 'Frankfurt (Oder)'], 'the coordinates of another place');
  eq(plan.left, [], 'nothing the list does not know');
  eq(plan.apart.map((a) => [a.spelling, a.city]), [['Oberhausen', 'Dusseldorf']], 'kept, though the rule would not make it');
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

  // Another spelling of the place is in a city by the groups of before: it goes there too
  const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { code: 'de' } });
  const stamps = { createdAt: 1, updatedAt: 1 };
  const old = await prisma.cityNormalized.create({ data: { normalizedCity: 'Dusseldorf', countryId, ...stamps } });
  await prisma.cityMapping.create({ data: { originalCity: 'Oberhausen', countryId, cityNormalizedId: old.id, latitude: 51.473, longitude: 6.881, source: 'geocoded', ...stamps } });
  await store('Oberhausen (Rheinland)', 'de');
  eq(await groupOf('Oberhausen (Rheinland)', 'de'), 'Dusseldorf', 'the city another spelling of the place has');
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
  const plan = planRegroup(await storedCities());
  // All but Bron's: what nobody has seen stays
  const keys = [...plan.changes, ...plan.corrections].map((c) => c.key);
  const bron = plan.changes.find((c) => c.moves.some((m) => m.spelling === 'Bron'))!;
  eq((await regroup(keys.filter((k) => k !== bron.key)))?.outcome, 'PARTIAL', 'what was not shown waits');
  eq([await groupOf('Bron'), await groupOf('Roubaix'), await groupOf('Montreuil')], ['Bron', 'Lille', 'Paris'], 'the rest is done');
  eq((await regroup(planRegroup(await storedCities()).changes.map((c) => c.key)))?.outcome, 'DONE', 'and then that one');
  eq([await groupOf('Bron'), await groupOf('Le Haillan'), await groupOf('Bordeaux'), await groupOf('Libourne'), await groupOf('Oberhausen', 'de'), await groupOf('München', 'de'), await groupOf('Lindau', 'de')],
    ['Lyon', 'Bordeaux', 'Bordeaux', 'Libourne', 'Dusseldorf', 'Munich', 'Lindau'], 'each where it belongs');
  const montreuil = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: 'Montreuil' }, include: { cityNormalized: true } });
  eq([montreuil.latitude! < 49, montreuil.cityNormalized.geonameId, montreuil.geonameId !== null], [true, 2988507, true], 'its own coordinates, its place, and the city’s');
  eq(await prisma.cityNormalized.count({ where: { normalizedCity: { in: ['Munchen', 'Boulogne-Sur-Mer Nord', 'Saint Gallen', 'Roubaix', 'Bron'] } } }), 0, 'a city without spellings is gone');
  const again = planRegroup(await storedCities());
  eq([again.changes, again.corrections, again.spellings, again.named, again.emptied], [[], [], [], [], []], 'a second plan has nothing to do');
  eq((await regroup(keys))?.outcome, 'DONE', 'and the old list changes nothing');
}

/** What this test stores is taken out again. */
async function clean(since: { mapping: number; city: number }) {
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
