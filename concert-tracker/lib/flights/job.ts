/**
 * Looks up flights to the users' concerts (#39), docs/FLIGHTS.md. Two kinds:
 *
 *   month  Aviasales, for every upcoming concert: what other people found lately
 *          for that month. Free.
 *   live   Ignav, for saved concerts only: what is on sale for the concert's
 *          days. Paid, so it asks only where 'month' saw a route.
 *
 * Runs in the web process: after start-up, every six hours, and shortly after a
 * change that needs it (kickFlights). Without a key a source is off, without
 * both the job does nothing. Each run has its row in JobRun (lib/jobRuns.ts).
 *
 * Each concert and departure airport has a row with the time of its next
 * search. It is moved ahead before asking: a failure, a crash or a second
 * process (two pods during a rollout) never repeats a request at once.
 */
import { prisma } from '@/lib/prisma';
import { serverToday } from '@/lib/concertDates';
import { getRelevantConcerts } from '@/lib/concerts';
import { distanceKm, NO_FLIGHT_KM } from '@/lib/distance';
import { recordRun, type RunResult } from '@/lib/jobRuns';
import { isSaved } from '@/lib/concertStatus';
import { retryWrite } from '@/lib/retryWrite';
import { airport, arrivalAirports, type NearAirport } from './airports';
import { countPaidRequest, endPause, Guard, PAID_PER_DAY, PAID_PER_MONTH, paidRequests } from './limits';
import { bestOffer, bestPerDays, OTHER_DAYS_EURO, type Offer } from './offers';
import { flightsEnabled, liveEvery, MONTH_EVERY, tripKey, type Kind } from './rules';
import { aviasalesMonth, ignavCheapestDays, ignavRoundTrip, type Answer, type Source } from './sources';
import { dayOf, daysKey, fitsConcert, otherDays, tripDays, tripsOf, unixOf, writeSearched, type Searched } from './tripDays';

const DAY = 86_400;
const HOUR = 3_600;

/** Airlines sell about eleven months ahead; for tomorrow's concert one would have to leave today. */
const FIRST_DAY_AHEAD = 2;
const LAST_DAY_AHEAD = 330;

/** After a failure. The paid source is asked again the next day only. */
const RETRY = { month: 6 * HOUR, live: DAY };

/** One concert as seen from one departure airport. */
interface Trip {
  concertId: number;
  origin: string;
  city: { lat: number; lon: number };
  dateStart: number;
  dateEnd: number;
  key: string;
  saved: boolean;
}

const now = () => Math.floor(Date.now() / 1000);

export async function flightKeys(): Promise<Record<Source, string | null>> {
  const rows = await prisma.setting.findMany({ where: { key: { in: ['TRAVELPAYOUTS_TOKEN', 'IGNAV_API_KEY'] } } });
  const value = (key: string) => rows.find((r) => r.key === key)?.value.trim() || null;
  return { aviasales: value('TRAVELPAYOUTS_TOKEN'), ignav: value('IGNAV_API_KEY') };
}

/** The upcoming concerts on the users' lists, from each airport their user departs from. */
async function wantedTrips(): Promise<Trip[]> {
  const today = serverToday();
  const trips = new Map<string, Trip>();
  for (const { id: userId } of await prisma.user.findMany({ select: { id: true } })) {
    const { concerts, home } = await getRelevantConcerts(userId);
    for (const c of concerts) {
      const { latitude: lat, longitude: lon } = c.cityMapping ?? {};
      const ahead = (c.dateStart - today) / DAY;
      if (lat == null || lon == null || c.delistedAt !== null || ahead < FIRST_DAY_AHEAD || ahead > LAST_DAY_AHEAD) continue;
      if (c.distanceKm === null || c.distanceKm < NO_FLIGHT_KM) continue;
      for (const { code } of home.departures) {
        if (distanceKm(airport(code)!, { lat, lon }) < NO_FLIGHT_KM) continue;
        const id = `${c.id} ${code}`;
        const saved = isSaved(c.status) || (trips.get(id)?.saved ?? false);
        trips.set(id, { concertId: c.id, origin: code, city: { lat, lon }, dateStart: c.dateStart, dateEnd: c.dateEnd, key: tripKey(c), saved });
      }
    }
  }
  return Array.from(trips.values());
}

async function rowsOf(trips: Trip[], kind: Kind) {
  const rows = await prisma.flightOffer.findMany({ where: { kind, concertId: { in: Array.from(new Set(trips.map((t) => t.concertId))) } } });
  return new Map(rows.map((r) => [`${r.concertId} ${r.origin}`, r]));
}
const isDue = (t: Trip, row: { nextAt: number; tripKey: string } | undefined) => !row || row.nextAt <= now() || row.tripKey !== t.key;

/** Take this search: false when another process has. One that wants it at the same moment is a conflict for the database (#185). A moved concert's old offer goes at once. */
async function claim(t: Trip, kind: Kind, known: boolean): Promise<boolean> {
  const { concertId, origin } = t;
  const next = { tripKey: t.key, nextAt: now() + RETRY[kind] };
  const one = (write: () => Promise<{ count: number }>) => retryWrite(write).then(({ count }) => count === 1);
  if (!known) return one(() => prisma.flightOffer.createMany({ data: [{ concertId, origin, kind, ...next }], skipDuplicates: true }));
  return await one(() => prisma.flightOffer.updateMany({ where: { concertId, origin, kind, tripKey: { not: t.key } }, data: { ...next, checkedAt: null, price: null } }))
    || one(() => prisma.flightOffer.updateMany({ where: { concertId, origin, kind, nextAt: { lte: now() } }, data: next }));
}

async function store(t: Trip, kind: Kind, offer: Offer | null, nextIn: number, searched: Searched = new Map()): Promise<void> {
  const at = now();
  await retryWrite(() => prisma.flightOffer.updateMany({
    where: { concertId: t.concertId, origin: t.origin, kind, tripKey: t.key },
    data: {
      checkedAt: at,
      nextAt: at + nextIn,
      destination: offer?.to ?? null,
      price: offer?.price ?? null,
      outMinutes: offer?.outMinutes ?? null,
      backMinutes: offer?.backMinutes ?? null,
      outStops: offer?.outStops ?? null,
      backStops: offer?.backStops ?? null,
      outDay: offer ? unixOf(offer.outDay) : null,
      backDay: offer ? unixOf(offer.backDay) : null,
      fits: offer !== null && fitsConcert(offer, t),
      airline: offer?.airline ?? null,
      pricedAt: offer ? (offer.pricedAt ?? at) : null,
      searched: writeSearched(searched),
    },
  }));
}

/** Run `work` on every item, a few at a time. */
async function each<T>(items: T[], workers: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  await Promise.all(Array.from({ length: workers }, async () => {
    for (const item of queue) await work(item);
  }));
}

const kmOf = (to: NearAirport[]) => {
  const km = new Map(to.map((a) => [a.code, a.km]));
  return (code: string) => km.get(code) ?? 0;
};

/** What came of one source in one run. */
interface SourceRun {
  guard: Guard;
  /** Searches that were due and could be made. */
  due: number;
  /** What it did, if it did anything. */
  summary?: string;
}

// -- month ----------------------------------------------------------------------

/** Before a paid search is tried a second time. */
const RETRY_WAIT_MS = 2_000;

/** Aviasales takes 600 requests a minute. */
const SPACING_MS = 125;

async function searchMonths(token: string, trips: Trip[]): Promise<SourceRun> {
  const guard = await Guard.load('aviasales');
  const rows = await rowsOf(trips, 'month');
  const due = trips.filter((t) => isDue(t, rows.get(`${t.concertId} ${t.origin}`)));
  if (due.length === 0 || guard.paused) return { guard, due: due.length };

  const started = Date.now();
  const today = dayOf(serverToday());
  // Concerts of one month share the routes to their airports.
  const asked = new Map<string, Promise<Answer<Offer[]>>>();
  let slot = started;
  const route = (from: string, to: string, out: string, back: string) => {
    const id = [from, to, out, back].join(' ');
    let answer = asked.get(id);
    if (!answer) {
      answer = (async (): Promise<Answer<Offer[]>> => {
        slot = Math.max(slot + SPACING_MS, Date.now());
        await new Promise((r) => setTimeout(r, slot - Date.now()));
        if (guard.paused) return { kind: 'retry', detail: 'paused' };
        const result = await aviasalesMonth(token, from, to, out, back);
        await guard.record(result);
        return result.kind === 'ok' ? { kind: 'ok', value: bestPerDays(result.value) } : result;
      })();
      asked.set(id, answer);
    }
    return answer;
  };

  let found = 0;
  let empty = 0;
  let failed = 0;
  await each(due, 4, async (t) => {
    if (guard.paused || !(await claim(t, 'month', rows.has(`${t.concertId} ${t.origin}`)))) return;
    const { out, back } = tripDays(t);
    const to = arrivalAirports(t.city).filter((a) => a.code !== t.origin);
    const answers = await Promise.all(to.map((a) => route(t.origin, a.code, out.slice(0, 7), back.slice(0, 7))));
    // One route without an answer may be the best one: keep what is known, try all again later.
    if (answers.some((a) => a.kind !== 'ok')) return void failed++;
    const offers = answers.flatMap((a) => (a.kind === 'ok' ? a.value : [])).filter((o) => o.outDay > today);
    const best = bestOffer(offers, kmOf(to), (o) => (fitsConcert(o, t) ? 0 : OTHER_DAYS_EURO));
    if (best) found++;
    else empty++;
    await store(t, 'month', best, MONTH_EVERY);
  });
  const summary = `aviasales: ${found} trip(s) with an offer, ${empty} without, ${failed} not answered; ${asked.size} request(s)`;
  console.log(`[job=flights] ${summary} in ${Math.round((Date.now() - started) / 1000)} s`);
  return { guard, due: due.length, summary };
}

// -- live -----------------------------------------------------------------------

/** The most one trip takes: exact days, two lengths of stay, and a second try for each and for the days they found. */
const PAID_PER_TRIP = 8;

async function searchLive(key: string, trips: Trip[], monthIsOn: boolean): Promise<SourceRun> {
  const guard = await Guard.load('ignav');
  const [rows, months] = await Promise.all([rowsOf(trips, 'live'), rowsOf(trips, 'month')]);
  const today = serverToday();

  const month = (t: Trip) => {
    const row = months.get(`${t.concertId} ${t.origin}`);
    return row && row.tripKey === t.key && row.checkedAt !== null ? row : undefined;
  };
  // Where nobody found a flight all month, a paid search finds none either. A
  // concert without any route gets one search, from the user's first airport.
  const routes = trips.filter((t) => month(t)?.destination);
  const only = new Map<number, string>();
  for (const t of [...routes, ...trips]) if (!only.has(t.concertId)) only.set(t.concertId, t.origin);
  /** The airport a paid search of this trip would ask about; null: there is none to make. */
  const target = (t: Trip): NearAirport | null => {
    const seen = month(t);
    if (monthIsOn && !seen) return null; // not looked up yet: after it, in this run or the next
    if (seen && !seen.destination && only.get(t.concertId) !== t.origin) return null;
    const near = arrivalAirports(t.city).filter((a) => a.code !== t.origin);
    return near.find((a) => a.code === seen?.destination) ?? near.find((a) => a.large) ?? near[0] ?? null;
  };
  const due = trips
    .filter((t) => isDue(t, rows.get(`${t.concertId} ${t.origin}`)))
    .flatMap((t) => { const to = target(t); return to ? [{ t, to }] : []; })
    .sort((a, b) => a.t.dateStart - b.t.dateStart);
  if (due.length === 0 || guard.paused) return { guard, due: due.length };

  let found = 0;
  let requests = 0;
  let searched = 0;
  let limit = '';
  const ask = async <T>(send: () => Promise<Answer<T>>): Promise<Answer<T>> => {
    for (let attempt = 1; ; attempt++) {
      await countPaidRequest();
      requests++;
      const answer = await send();
      if (answer.kind !== 'retry' || answer.afterSeconds || attempt === 2) {
        await guard.record(answer);
        return answer;
      }
      await new Promise((r) => setTimeout(r, RETRY_WAIT_MS));
    }
  };

  for (const { t, to } of due) {
    if (guard.paused) break;
    const seen = month(t);
    const used = await paidRequests();
    if (used.today + PAID_PER_TRIP > PAID_PER_DAY || used.month + PAID_PER_TRIP > PAID_PER_MONTH) {
      limit = `enough for now, ${used.today} request(s) today and ${used.month} in 30 days; the rest waits`;
      console.warn(`[job=flights] ignav: ${limit}`);
      break;
    }
    if (!(await claim(t, 'live', rows.has(`${t.concertId} ${t.origin}`)))) continue;
    searched++;

    const { out, back } = tripDays(t);
    const exact = await ask(() => ignavRoundTrip(key, t.origin, to.code, out, back));
    if (exact.kind !== 'ok') continue;
    const offers = exact.value;
    const searchedDays: Searched = new Map([[daysKey(out, back), Infinity]]);
    // Low-cost airlines fly on some days only: where a direct flight exists, look around the exact days.
    const nonStop = (o: { outStops: number | null; backStops: number | null }) => o.outStops === 0 && o.backStops === 0;
    let complete = true;
    if (seen && nonStop(seen) && !offers.some((o) => nonStop(o) && fitsConcert(o, t))) {
      for (const stay of otherDays(t, today + DAY)) {
        const days = await ask(() => ignavCheapestDays(key, t.origin, to.code, stay.firstOut, stay.lastOut, stay.nights));
        if (days.kind !== 'ok') { complete = false; break; }
        for (const trip of tripsOf(stay)) searchedDays.set(trip, Infinity);
        for (const d of days.value) {
          const trip = daysKey(d.out, d.back);
          if (searchedDays.has(trip)) searchedDays.set(trip, Math.round(d.price));
        }
        const cheapest = days.value.sort((a, b) => a.price - b.price)[0];
        if (!cheapest) continue;
        const around = await ask(() => ignavRoundTrip(key, t.origin, to.code, cheapest.out, cheapest.back));
        if (around.kind === 'ok') {
          offers.push(...around.value);
          searchedDays.set(daysKey(cheapest.out, cheapest.back), Infinity);
        } else complete = false;
        break;
      }
    }
    const best = bestOffer(offers.filter((o) => fitsConcert(o, t)), () => to.km);
    if (best) found++;
    // An unfinished search is stored for its flights, but "nothing" is not believed.
    if (best || complete) await store(t, 'live', best, complete ? liveEvery((t.dateStart - today) / DAY) : RETRY.live, searchedDays);
  }
  const did = searched > 0 ? `${searched} trip(s) searched, ${found} with an offer; ${requests} request(s)` : '';
  if (did) console.log(`[job=flights] ignav: ${did}`);
  const summary = [did, limit].filter(Boolean).join('; ');
  return { guard, due: due.length, summary: summary && `ignav: ${summary}` };
}

// -- when -----------------------------------------------------------------------

const EVERY_MS = 6 * HOUR * 1000;
const AFTER_START_MS = 60_000;
const AFTER_CHANGE_MS = 5_000;

/** On globalThis: the start-up hook and the routes are separate bundles, each with its own copy of this module (as in app/api/ingest/worker.ts). */
interface JobState {
  scheduled: boolean;
  running: boolean;
  again: boolean;
  timer: NodeJS.Timeout | null;
  /** The next run is for a change somebody made. */
  kicked?: boolean;
}
const state = ((globalThis as { __flightsJob?: JobState }).__flightsJob ??= { scheduled: false, running: false, again: false, timer: null });

type Keys = Awaited<ReturnType<typeof flightKeys>>;

/** One pass over everything that is due. `pausedUntil`: when a paused source may be asked again (unix seconds), or null. */
export async function runFlights(keys: Keys): Promise<RunResult & { pausedUntil: number | null }> {
  const trips = await wantedTrips();
  const months = keys.aviasales ? await searchMonths(keys.aviasales, trips) : null;
  // A refused key is no key: the paid source doesn't wait for it.
  const live = keys.ignav ? await searchLive(keys.ignav, trips.filter((t) => t.saved), months !== null && !months.guard.refused) : null;
  const sources = [months, live].filter((s) => s !== null);
  const paused = sources.filter((s) => s.guard.paused);
  // A pause while nothing is due keeps nobody waiting
  const missed = paused.filter((s) => s.due > 0);
  return {
    outcome: missed.length > 0 ? 'PARTIAL' : 'DONE',
    summary: sources.map((s) => s.summary).filter(Boolean).join('. ') || (missed.length > 0 ? null : 'nothing was due'),
    error: missed.map((s) => `${s.guard.source} is paused: ${s.guard.reason}`).join('. ') || null,
    pausedUntil: paused.length > 0 ? Math.min(...paused.map((s) => s.guard.until)) : null,
  };
}

function schedule(ms: number): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => void run(), ms);
  state.timer.unref?.();
}

async function run(): Promise<void> {
  if (state.running) {
    state.again = true;
    return;
  }
  state.running = true;
  state.again = false;
  const startedBy = state.kicked ? 'user' : 'schedule';
  state.kicked = false;
  let next = EVERY_MS;
  try {
    const keys = await flightKeys();
    if (!keys.aviasales && !keys.ignav) return;
    await recordRun({ job: 'flights', startedBy }, async () => {
      const result = await runFlights(keys);
      const { pausedUntil } = result;
      if (pausedUntil !== null) next = Math.min(next, Math.max(pausedUntil * 1000 - Date.now(), 0) + 1000);
      return result;
    });
  } catch (e) {
    console.error('[job=flights] failed:', e);
  } finally {
    state.running = false;
    schedule(state.again ? AFTER_CHANGE_MS : next);
  }
}

/** Something changed that may need a search: a saved concert, an airport, a key. Several changes in a row are one run. */
export function kickFlights(): void {
  if (!state.scheduled) return; // tests, scripts
  state.kicked = true;
  if (state.running) state.again = true;
  else schedule(AFTER_CHANGE_MS);
}

/** A source has a new key: ask it without waiting for the end of a pause. */
export async function checkFlightsNow(source: Source): Promise<void> {
  await endPause(source);
  kickFlights();
}

export function scheduleFlights(): void {
  if (state.scheduled) return;
  if (!flightsEnabled()) return console.log('[job=flights] off (FLIGHTS_JOB_ENABLED=false)');
  state.scheduled = true;
  schedule(AFTER_START_MS);
}
