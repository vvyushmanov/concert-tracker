/**
 * The stored cities, put right (#346). Server only.
 *
 * A city (CityNormalized) has its suburbs' spellings, too: Saint-Denis counts as Paris. What is stored comes from two
 * older rules. One city has two names ("München", "Munich"), some spellings went to whatever city was stored near
 * (Bordeaux under Libourne), and suburbs that came later stand alone.
 *
 * planRegroup() says what would change and changes nothing. A group that is right stays as it is, also where
 * today's rule (lib/places.ts) wouldn't make it. Only regroup() writes, what an admin has seen and pressed for.
 */
import { createCity, STEPS } from '@/lib/cityGroups';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { kmBetween, placeById, placeKey, placeOf, placesNamed, SAME_AREA_KM, suburbOf, type Place, type Point } from '@/lib/places';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { toLatin } from '@/lib/sameShow';

/** From so many inhabitants on, a place that the rule wouldn't have put where it is is shown to the owner. */
const SHOWN_FROM = 50_000;
/** Stored coordinates this far from the place they are of are another place's. */
const WRONG_COORDS_KM = 25;

export interface MappingRow {
  id: number;
  spelling: string;
  countryId: number;
  cityId: number;
  latitude: number | null;
  longitude: number | null;
  source: string;
  geonameId: number | null;
  concerts: number;
}
export interface CityRow {
  id: number;
  name: string;
  countryId: number;
  geonameId: number | null;
}
export interface Stored {
  mappings: MappingRow[];
  cities: CityRow[];
  /** countryId → "fr" */
  codes: Map<number, string>;
}

/**
 * repaired: it was in a city it doesn't belong to. joins: a suburb that stood alone. alone: it gets a city of its own
 * again. merged: its city is another one under a second name.
 */
export type Kind = 'repaired' | 'joins' | 'alone' | 'merged';
export interface Move {
  mappingId: number;
  spelling: string;
  fromId: number;
  from: string;
  kind: Kind;
  reason: string;
  /** From the spelling to its new city; null: where it is isn't known. */
  km: number | null;
  concerts: number;
}
/** Everything that goes into one city. */
export interface Change {
  key: string;
  countryId: number;
  code: string;
  /** null: the city isn't stored yet. */
  cityId: number | null;
  name: string;
  /** null: a village the list doesn't know, under its own name. */
  place: Place | null;
  moves: Move[];
}
/** A spelling whose stored coordinates are another place's. */
export interface Correction {
  key: string;
  mappingId: number;
  spelling: string;
  code: string;
  latitude: number;
  longitude: number;
  km: number | null;
  concerts: number;
}
/** A big place in another's city by the groups of before, which the rule would keep apart. It stays: the owner decides. */
export interface Apart {
  mappingId: number;
  code: string;
  spelling: string;
  inhabitants: number;
  city: string;
  km: number;
  concerts: number;
}
export interface Plan {
  apart: Apart[];
  changes: Change[];
  corrections: Correction[];
  /** Spellings the list doesn't know, in a city of another name: they stay. */
  left: { code: string; spelling: string; city: string; concerts: number }[];
  /** How many spellings the list doesn't know. */
  unknown: number;
  /** Which place a spelling is, where that isn't stored yet. */
  spellings: { mappingId: number; geonameId: number }[];
  /** Which place a city is named after, likewise. */
  named: { cityId: number; geonameId: number }[];
  /** Cities that have no spelling afterwards. */
  emptied: number[];
}

const short = (spelling: string) => spelling.replace(/\s*\([^)]*\)\s*$/, '');
const pointOf = (m: MappingRow): Point | undefined => (m.latitude === null || m.longitude === null ? undefined : { latitude: m.latitude, longitude: m.longitude });

/** What one country's spellings and cities should be. */
function planCountry(countryId: number, code: string, mappings: MappingRow[], cities: CityRow[], plan: Plan): void {
  const placeFor = new Map(mappings.map((m) => [m.id, placeOf(code, m.spelling, pointOf(m))]));
  const where = (m: MappingRow): Point | undefined => placeFor.get(m.id) ?? pointOf(m);
  const members = new Map<number, MappingRow[]>(cities.map((c) => [c.id, []]));
  for (const m of mappings) members.get(m.cityId)?.push(m);

  /** The place a stored city is named after. */
  const namedAfter = new Map(cities.map((city): [number, Place | undefined] => {
    const its = members.get(city.id)!;
    const stored = city.geonameId === null ? undefined : placeById(code, city.geonameId);
    if (stored) return [city.id, stored];
    const all = placesNamed(code, city.name);
    const near = all.find((p) => its.some((m) => where(m) && kmBetween(where(m)!, p) <= SAME_AREA_KM));
    return [city.id, near ?? all[0] ?? placeFor.get(its.find((m) => placeKey(short(m.spelling)) === placeKey(city.name))?.id ?? 0)];
  }));
  const nameOf = new Map(cities.map((c) => [c.id, c.name]));
  /** A spelling of the city itself. */
  const isOwn = (m: MappingRow): boolean => {
    const place = placeFor.get(m.id);
    return place ? place.id === namedAfter.get(m.cityId)?.id : placeKey(m.spelling) === placeKey(nameOf.get(m.cityId)!);
  };
  /**
   * A city that is smaller than one of its members is none: all of them are judged again. A member from far away is
   * wrong by itself, and says nothing about the others.
   */
  const broken = new Set(cities.filter((c) => {
    const city = namedAfter.get(c.id);
    return city && members.get(c.id)!.some((m) => {
      const place = placeFor.get(m.id);
      return !isOwn(m) && !!place && place.inhabitants > city.inhabitants && kmBetween(place, city) <= SAME_AREA_KM;
    });
  }).map((c) => c.id));
  /** In another city's group, and rightly so. */
  const belongs = (m: MappingRow): boolean => {
    const city = namedAfter.get(m.cityId);
    const at = where(m);
    return !isOwn(m) && !!city && !broken.has(m.cityId) && (!at || kmBetween(at, city) <= SAME_AREA_KM);
  };
  /** Place → the city it is in by today's groups. */
  const today = new Map<number, Place>();
  for (const m of mappings) {
    const place = placeFor.get(m.id);
    if (place && belongs(m)) today.set(place.id, namedAfter.get(m.cityId)!);
  }
  /** The city a place belongs to: by today's groups or the rule, step by step; itself if it is nobody's suburb. */
  const cityFor = (place: Place): Place => {
    let city = place;
    for (let step = 0; step < STEPS; step++) {
      const next = today.get(city.id) ?? suburbOf(code, city);
      if (!next || next.id === city.id || next.inhabitants < city.inhabitants || kmBetween(place, next) > SAME_AREA_KM) break;
      city = next;
    }
    return city;
  };

  /** The same by the rule alone, whatever is grouped today. */
  const byRule = (place: Place): Place => {
    let city = place;
    for (let step = 0; step < STEPS; step++) {
      const next = suburbOf(code, city);
      if (!next || kmBetween(place, next) > SAME_AREA_KM) break;
      city = next;
    }
    return city;
  };

  /** → the place whose city a spelling goes to; `alone`: a village under its own name; undefined: it stays. */
  const target = (m: MappingRow): Place | 'alone' | undefined => {
    const at = where(m);
    const place = placeFor.get(m.id);
    if (belongs(m)) {
      // The city may be a suburb itself: then all of it goes on
      const city = cityFor(namedAfter.get(m.cityId)!);
      if (!at || kmBetween(at, city) <= SAME_AREA_KM) return city;
    }
    if (place) return cityFor(place);
    const around = at && suburbOf(code, at);
    if (around) return cityFor(around);
    // Unknown and nobody's suburb: it leaves a city it can't belong to, if it is known where it is
    return !isOwn(m) && at && !belongs(m) ? 'alone' : undefined;
  };

  // Each spelling's destination: a place, a village's own name, or the city it is in
  const targets = new Map(mappings.map((m) => [m.id, target(m)]));
  const cityByPlace = new Map<number, CityRow>();
  const wanted = new Set([...targets.values()].flatMap((t) => (typeof t === 'object' ? [t.id] : [])));
  for (const id of wanted) {
    const [first] = cities.filter((c) => namedAfter.get(c.id)?.id === id).sort((a, b) => {
      const rank = (c: CityRow) => [Number(c.geonameId === id), Number(placeKey(c.name) === placeKey(toLatin(namedAfter.get(c.id)!.name))), members.get(c.id)!.length];
      const [x, y] = [rank(a), rank(b)];
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || a.id - b.id;
    });
    if (first) cityByPlace.set(id, first);
  }

  const changes = new Map<string, Change>();
  const stays = new Set<number>();
  for (const m of mappings) {
    const to = targets.get(m.id);
    const place = placeFor.get(m.id);
    if (place && m.geonameId !== place.id) plan.spellings.push({ mappingId: m.id, geonameId: place.id });
    if (!place) {
      plan.unknown++;
      if (to === undefined && !isOwn(m)) plan.left.push({ code, spelling: m.spelling, city: nameOf.get(m.cityId)!, concerts: m.concerts });
    } else if (m.source !== 'manual') {
      const at = pointOf(m);
      const off = at ? kmBetween(at, place) : null;
      if (off === null || off > WRONG_COORDS_KM) {
        const { latitude, longitude } = place;
        plan.corrections.push({ key: `c${m.id}`, mappingId: m.id, spelling: m.spelling, code, latitude, longitude, km: off === null ? null : Math.round(off), concerts: m.concerts });
      }
    }

    if (place && place.inhabitants >= SHOWN_FROM && typeof to === 'object' && to.id !== place.id && belongs(m) && byRule(place).id !== to.id) {
      plan.apart.push({ mappingId: m.id, code, spelling: m.spelling, inhabitants: place.inhabitants, city: toLatin(to.name), km: Math.round(kmBetween(place, to)), concerts: m.concerts });
    }

    const city = typeof to === 'object' ? cityByPlace.get(to.id) : undefined;
    const village = to === 'alone' ? cities.find((c) => placeKey(c.name) === placeKey(toLatin(m.spelling))) : undefined;
    const into = to === undefined ? m.cityId : (city ?? village)?.id ?? null;
    if (into === m.cityId) {
      stays.add(m.cityId);
      continue;
    }
    const goes = typeof to === 'object' ? to : null;
    const name = (into === null ? null : nameOf.get(into)) ?? toLatin(goes?.name ?? m.spelling);
    const current = namedAfter.get(m.cityId);
    const at = where(m);
    const km = at && goes ? Math.round(kmBetween(at, goes)) : null;
    const wrong = !current ? 'its city is not known in this country'
      : broken.has(m.cityId) ? `${current.name} is smaller than what it holds`
      : at && kmBetween(at, current) > SAME_AREA_KM ? `${Math.round(kmBetween(at, current))} km from ${current.name}` : null;
    const [kind, reason]: [Kind, string] = goes && current?.id === goes.id ? ['merged', 'one city under two names']
      : !goes || goes.id === place?.id ? ['alone', wrong ?? 'a place of its own']
      : isOwn(m) || belongs(m) ? ['joins', place && today.has(place.id) ? 'another spelling of it is there' : `a suburb of ${name}`]
      : ['repaired', wrong ?? `a suburb of ${name}`];
    const id = `${countryId}:${goes?.id ?? placeKey(name)}`;
    const change = changes.get(id) ?? { key: id, countryId, code, cityId: into, name, place: goes, moves: [] };
    changes.set(id, change);
    change.moves.push({ mappingId: m.id, spelling: m.spelling, fromId: m.cityId, from: nameOf.get(m.cityId)!, kind, reason, km, concerts: m.concerts });
  }

  for (const change of changes.values()) {
    change.key += `:${change.moves.map((m) => m.mappingId).join()}`;
    plan.changes.push(change);
    if (change.cityId !== null) stays.add(change.cityId);
  }
  for (const [geonameId, city] of cityByPlace) {
    if (city.geonameId !== geonameId && stays.has(city.id)) plan.named.push({ cityId: city.id, geonameId });
  }
  plan.emptied.push(...cities.filter((c) => !stays.has(c.id)).map((c) => c.id));
}

/** What regrouping would change. Pure: the rows and the list of places. */
export function planRegroup({ mappings, cities, codes }: Stored): Plan {
  const plan: Plan = { apart: [], changes: [], corrections: [], left: [], unknown: 0, spellings: [], named: [], emptied: [] };
  for (const [countryId, code] of codes) {
    const theirs = cities.filter((c) => c.countryId === countryId);
    if (theirs.length) planCountry(countryId, code, mappings.filter((m) => m.countryId === countryId), theirs, plan);
  }
  return plan;
}

export async function storedCities(): Promise<Stored> {
  const [mappings, cities, countries] = await Promise.all([
    prisma.cityMapping.findMany({ orderBy: { id: 'asc' }, include: { _count: { select: { concerts: true } } } }),
    prisma.cityNormalized.findMany({ orderBy: { id: 'asc' } }),
    prisma.country.findMany({ select: { id: true, code: true } }),
  ]);
  return {
    mappings: mappings.map((m) => ({
      id: m.id, spelling: m.originalCity, countryId: m.countryId, cityId: m.cityNormalizedId, latitude: m.latitude, longitude: m.longitude,
      source: m.source, geonameId: m.geonameId, concerts: m._count.concerts,
    })),
    cities: cities.map((c) => ({ id: c.id, name: c.normalizedCity, countryId: c.countryId, geonameId: c.geonameId })),
    codes: new Map(countries.map((c) => [c.id, c.code])),
  };
}

const now = () => Math.floor(Date.now() / 1000);

/** One city takes its spellings. A spelling that has left meanwhile stays where it went. */
const move = (change: Change): Promise<number> => retryWrite(() => prisma.$transaction(async (tx) => {
  const { countryId, code, place, name } = change;
  const found = change.cityId !== null ? await tx.cityNormalized.findUnique({ where: { id: change.cityId } })
    : await tx.cityNormalized.findFirst({ where: place ? { countryId, geonameId: place.id } : { countryId, normalizedCity: name } });
  const cityNormalizedId = found?.id ?? (place
    ? await createCity(tx, { id: countryId, code }, place, null, change.moves.some((m) => placeOf(code, m.spelling)?.id === place.id))
    : (await tx.cityNormalized.create({ data: { normalizedCity: name, countryId, createdAt: now(), updatedAt: now() } })).id);
  let moved = 0;
  for (const m of change.moves) {
    moved += (await tx.cityMapping.updateMany({ where: { id: m.mappingId, cityNormalizedId: m.fromId }, data: { cityNormalizedId, updatedAt: now() } })).count;
  }
  return moved;
}));

/** Its coordinates are the place's from now on, and what flights to the wrong ones cost is searched again. */
const correct = ({ mappingId, latitude, longitude }: Correction): Promise<void> => retryWrite(() => prisma.$transaction(async (tx) => {
  await tx.cityMapping.update({ where: { id: mappingId }, data: { latitude, longitude, source: 'geonames', coordsCheckedAt: null, updatedAt: now() } });
  await tx.flightOffer.deleteMany({ where: { concert: { cityMappingId: mappingId } } });
}));

/**
 * Change what an admin has seen (the keys of the plan's changes and corrections); what has changed since is left.
 * Which place each spelling is gets stored with it. Not beside a batch that is being written: call it through
 * betweenBatches() of the ingest worker. null: another run is at work.
 */
export function regroup(shown: string[]): Promise<RunResult | null> {
  const tag = jobTag('cities');
  return runTask({ job: 'cities', startedBy: 'user', deadlineS: 5 * 60, tag }, async (signal) => {
    const plan = planRegroup(await storedCities());
    const keys = new Set(shown);
    let moved = 0;
    let corrected = 0;
    for (const change of plan.changes) {
      if (signal.aborted || !keys.has(change.key)) continue;
      moved += await move(change);
      for (const m of change.moves) console.log(`${tag} ${change.code} ${m.spelling}: ${m.from} → ${change.name} (${m.kind}: ${m.reason})`);
    }
    for (const c of plan.corrections) {
      if (signal.aborted || !keys.has(c.key)) continue;
      await correct(c);
      corrected++;
    }
    for (let i = 0; i < plan.spellings.length && !signal.aborted; i += 100) {
      await retryWrite(() => prisma.$transaction(async (tx) => {
        for (const { mappingId, geonameId } of plan.spellings.slice(i, i + 100)) await tx.cityMapping.updateMany({ where: { id: mappingId }, data: { geonameId } });
      }));
    }
    // By what is stored now: a city that was left out above keeps its spellings, and so it stays
    for (const { cityId, geonameId } of plan.named) await retryWrite(() => prisma.cityNormalized.updateMany({ where: { id: cityId, geonameId: null }, data: { geonameId } }));
    await retryWrite(() => prisma.cityNormalized.deleteMany({ where: { id: { in: plan.emptied }, cityMappings: { none: {} } } }));

    const left = planRegroup(await storedCities());
    const open = left.changes.length + left.corrections.length;
    return {
      outcome: open === 0 ? 'DONE' : 'PARTIAL',
      summary: `${moved} spelling(s) moved, ${corrected} put in their place on the map`,
      error: open === 0 ? null : signal.aborted ? `It took too long: ${open} change(s) are left` : `${open} change(s) have changed since the list was made, or are new`,
    };
  });
}
