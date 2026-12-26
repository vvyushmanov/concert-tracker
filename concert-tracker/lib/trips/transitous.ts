/**
 * One question to Transitous (https://transitous.org/api/), which has the public timetables of trains and
 * buses, for open-source projects that earn nothing (#222). When it may be asked: rideTimes.ts. Server only.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import type { Answer } from '@/lib/flights/sources';
import { ask as askProvider, found, isObject, type Lookup } from '@/lib/providers/lookup';
import { byEffort, WINDOW, type Connection, type Part, type Times } from './timetable';

export type At = { lat: number; lon: number };

const TIMEOUT_S = 30;
/**
 * To the first station and from the last one: half an hour by bicycle, about as far and as fast as a city's own
 * trains and buses go. Those are missing for days some weeks ahead, and on foot Paris had no Gare de l'Est (#386).
 */
const REACH_S = 1800;
const LONGEST_MINUTES = 16 * 60;
/** No plane. RAIL has all trains in it, the underground too. */
const MODES = 'RAIL,COACH,BUS,TRAM,FERRY,FUNICULAR';
/** Those that go from city to city; with the others one gets to the station. */
const FAR = new Set(['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL', 'REGIONAL_FAST_RAIL', 'REGIONAL_RAIL', 'RAIL', 'COACH', 'FERRY']);
const STREET = new Set(['WALK', 'BIKE', 'RENTAL', 'CAR', 'CAR_PARKING', 'CAR_DROPOFF', 'ODM', 'RIDE_SHARING', 'FLEX']);
/** What takes this long is the way itself: a bus between small towns, a suburban train to the next city. */
const LONG_S = 40 * 60;
/** What they answer, with a 400, for a day after the last one they have: about three months from now. */
const NOT_OUT = /outside of loaded timetable window/;
/** Until then they must have it. */
const SURELY_OUT = 30 * DAY;
/** So many are kept for one part of a day. */
const KEPT = 12;

/** Offsets change twice a year, so by the moment. */
function localTime(at: number, tz: string): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const p = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** That hour of a day there, in ms. */
export function momentOf(day: number, hour: number, tz: string): number {
  const wanted = (day + hour * 3600) * 1000;
  const off = (at: number) => { const { day: d, time } = localTime(at, tz); return Date.parse(`${d}T${time}:00Z`) - at; };
  // The second time with the offset of about that moment: it is another one on two days a year
  return wanted - off(wanted - off(wanted));
}

export function planUrl(from: At, to: At, day: number, part: Part, tz: string): URL {
  const { from: hour, hours } = WINDOW[part];
  const url = new URL('https://api.transitous.org/api/v6/plan');
  url.search = new URLSearchParams({
    fromPlace: `${from.lat},${from.lon}`, toPlace: `${to.lat},${to.lon}`, time: new Date(momentOf(day, hour, tz)).toISOString(), searchWindow: String(hours * 3600),
    transitModes: MODES, preTransitModes: 'BIKE', postTransitModes: 'BIKE', maxPreTransitTime: String(REACH_S), maxPostTransitTime: String(REACH_S), maxTravelTime: String(LONGEST_MINUTES),
    detailedLegs: 'false', detailedTransfers: 'false', numItineraries: '1', // more would be looked for on other days, too
  }).toString();
  return url;
}

const text = (value: unknown, length: number): string => (typeof value === 'string' ? Array.from(value.trim()).slice(0, length).join('') : '');
const moment = (value: unknown): number => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(at)) throw new Error('a leg without a time');
  return at;
};

interface Found extends Connection { out: number; in: number; day: string; ids: string }

function connection(itinerary: any, tz: { from: string; to: string }): Found | null {
  if (!Array.isArray(itinerary?.legs)) throw new Error('no legs');
  const legs: any[] = itinerary.legs.filter((l: any) => !STREET.has(l?.mode));
  if (legs.length === 0 || legs.some((l) => l.cancelled === true)) return null;
  const times = legs.map((l) => ({ out: moment(l.scheduledStartTime ?? l.startTime), in: moment(l.scheduledEndTime ?? l.endTime) }));
  const far = legs.map((l, i) => FAR.has(l.mode) || times[i].in - times[i].out >= LONG_S * 1000);
  const [a, b] = far.includes(true) ? [far.indexOf(true), far.lastIndexOf(true)] : [0, legs.length - 1];
  // One train under two numbers, or a carriage that goes on with another: one stays in one's seat
  const name = (l: any) => text(l.displayName, 40) || text(l.routeShortName, 40) || text(l.agencyName, 40) || (l.mode === 'BUS' || l.mode === 'COACH' ? 'Bus' : 'Train');
  const main = legs.slice(a, b + 1);
  const boarded = main.filter((l, i) => i === 0 || (l.interlineWithPreviousLeg !== true && !(l.displayName && l.displayName === main[i - 1].displayName)));
  const [out, back] = [times[a].out, times[b].in];
  const [leaves, arrives] = [localTime(out, legs[a].from?.tz || tz.from), localTime(back, legs[b].to?.tz || tz.to)];
  return {
    leaves: leaves.time, arrives: arrives.time, nights: Math.round((Date.parse(arrives.day) - Date.parse(leaves.day)) / 86_400_000),
    minutes: Math.round((back - out) / 60_000), door: Math.round((moment(itinerary.endTime) - moment(itinerary.startTime)) / 60_000), changes: boarded.length - 1,
    from: text(legs[a].from?.name, 80), to: text(legs[b].to?.name, 80),
    lines: boarded.slice(0, 6).map(name),
    out, in: back, day: leaves.day, ids: main.map((l) => l.tripId ?? `${l.routeShortName} ${l.startTime}`).join(),
  };
}

/** The connections that leave on that day, by the hour: each once, and none for which there is a better one. Throws when it isn't an answer. */
export function readPlan(body: any, day: number, tz: { from: string; to: string }): Connection[] {
  if (!isObject(body) || !Array.isArray(body.itineraries)) throw new Error('no itineraries');
  const key = new Date(day * 1000).toISOString().slice(0, 10);
  const all = body.itineraries.map((i: any) => connection(i, tz)).filter((c): c is Found => c !== null && c.day === key && c.minutes > 0);
  // The same train is there from each station it stops at in the city
  const once = new Map<string, Found>();
  for (const c of all) if (!once.has(c.ids) || once.get(c.ids)!.door > c.door) once.set(c.ids, c);
  const list = Array.from(once.values());
  const better = (o: Found, c: Found) => o.out >= c.out && o.in <= c.in && o.changes <= c.changes && o.door <= c.door && (o.out > c.out || o.in < c.in || o.changes < c.changes || o.door < c.door);
  const good = list.filter((c) => !list.some((o) => better(o, c))).sort(byEffort).slice(0, KEPT).sort((a, b) => a.out - b.out || a.in - b.in);
  return good.map(({ leaves, arrives, nights, minutes, door, changes, from, to, lines }) => ({ leaves, arrives, nights, minutes, door, changes, from, to, lines }));
}

/** `contact`: an address where they reach whoever runs this server. They ask for that, in every request. */
export async function askTransitous(contact: string, from: At, to: At, day: number, part: Part, tz: { from: string; to: string }, now: number): Promise<Answer<Times>> {
  const reply = await askProvider(planUrl(from, to, day, part, tz.from), TIMEOUT_S, (body): Lookup<Times> => found(readPlan(body, day, tz)), {
    init: { headers: { 'User-Agent': `ConcertTracker/1.0 (${contact})` } },
    explain: (status, body) => (status === 400 && day > now + SURELY_OUT && NOT_OUT.test(String(body?.error)) ? found('later') : null),
  });
  if (reply.kind === 'found') return { kind: 'ok', value: reply.value };
  if (reply.kind === 'config_error' && (reply.status === 401 || reply.status === 403)) return { kind: 'refused', status: reply.status, detail: reply.detail };
  return { kind: 'retry', detail: reply.detail, ...(reply.kind === 'retryable' && reply.retryAfter && { afterSeconds: reply.retryAfter }) };
}
