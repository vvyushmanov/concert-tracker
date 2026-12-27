/**
 * The flights on sale for the way there and back of a trip, or for one of the two (#357), docs/FLIGHTS.md: asked for when
 * somebody wants to choose one, and kept some hours for everybody. From Ignav, with a daily limit of their own. Server only.
 */
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey, serverToday } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import type { FlightOffer } from '@/lib/trips/tickets';
import { airport } from './airports';
import { flightKeys } from './job';
import { BY_HAND_PER_DAY, BY_HAND_PER_MONTH, countByHand, countForDays, DAYS_PER_DAY, DAYS_PER_MONTH, Guard, requestsByHand, requestsForDays } from './limits';
import type { StoredOffer } from './offers';
import { LAST_DAY_AHEAD, searchEnabled } from './rules';
import { ignavOnSale, ignavSellers, type Answer, type Leg, type Seller } from './sources';
import { offerCost } from './view';

const HOUR = 3_600;
const KEPT = 6 * HOUR;
/** The list one chooses from. All are kept: a chosen flight that got dearer is still sold. */
const MOST = 30;

/** Why there is no list: no key here, not on sale yet, enough for today, or no answer. */
export type WhyNot = 'off' | 'later' | 'limit' | 'failed';
type Result<T> = { value: T } | { why: WhyNot };

/** "LIS-PRG-2027-02-06,VIE-LIS-2027-02-14": one way or two, between airports there are, from today on. Null: it isn't that. */
export function parseLegs(text: string | null, today: number): Leg[] | null {
  const legs = (text ?? '').split(',').map((t): Leg | null => {
    const [, from, to, day] = /^([A-Z]{3})-([A-Z]{3})-(\d{4}-\d{2}-\d{2})$/.exec(t) ?? [];
    const at = parseDayKey(day ?? '');
    return from !== to && at !== null && at >= today && airport(from) && airport(to) ? { from, to, day: concertDayKey(at) } : null;
  });
  return legs.length > 2 || legs.some((l) => l === null) || (legs[1] && legs[1]!.day < legs[0]!.day) ? null : (legs as Leg[]);
}

/** On globalThis, for all of this server: each search is asked for once, however many wait; who may ask is decided one after the other; the failures in a row. */
interface State {
  asking: Map<string, Promise<Result<StoredOffer[]>>>;
  turn: Promise<unknown>;
  failures: number;
}
const state = ((globalThis as { __onSale?: State }).__onSale ??= { asking: new Map(), turn: Promise.resolve(), failures: 0 });

/** A flight somebody chooses; the prices of the days around a trip (dayPrices.ts). */
const LIMITS = {
  hand: { used: requestsByHand, count: countByHand, perDay: BY_HAND_PER_DAY, perMonth: BY_HAND_PER_MONTH },
  days: { used: requestsForDays, count: countForDays, perDay: DAYS_PER_DAY, perMonth: DAYS_PER_MONTH },
};
/** False: enough for today, or this month. Counted before it is sent. */
function countRequest({ used, count, perDay, perMonth }: (typeof LIMITS)[keyof typeof LIMITS]): Promise<boolean> {
  const counted = state.turn.then(async () => {
    const { today, month } = await used();
    if (today >= perDay || month >= perMonth) return false;
    await count();
    return true;
  });
  state.turn = counted.catch(() => {});
  return counted;
}

/** One paid request while a user waits, within the limit for what it is. */
export async function askPaid<T>(what: keyof typeof LIMITS, send: (key: string) => Promise<Answer<T>>): Promise<Result<T>> {
  const { ignav: key } = await flightKeys();
  if (!key || !searchEnabled()) return { why: 'off' };
  const guard = await Guard.load('ignav');
  if (guard.paused) return { why: 'failed' };
  if (!(await countRequest(LIMITS[what]))) return { why: 'limit' };
  const answer = await send(key);
  guard.failures = state.failures;
  await guard.record(answer);
  // After a pause, or with another key, it begins anew
  state.failures = guard.paused ? 0 : guard.failures;
  if (answer.kind === 'ok') return { value: answer.value };
  console.warn(`[trips] ignav: ${answer.detail}`);
  return { why: 'failed' };
}

const cost = (o: StoredOffer): number => offerCost({ price: o.euros, outMinutes: o.legs.reduce((sum, l) => sum + (l.minutes ?? 0), 0), backMinutes: 0 }, 0);

async function search(legs: Leg[], now: number): Promise<Result<StoredOffer[]>> {
  const key = legs.map((l) => `${l.from}-${l.to}-${l.day}`).join(',');
  const row = await prisma.flightSearch.findUnique({ where: { legs: key } });
  if (row && row.askedAt > now - KEPT) return { value: JSON.parse(row.offers) };
  if (parseDayKey(legs[legs.length - 1].day)! > serverToday(now) + LAST_DAY_AHEAD * DAY) return { why: 'later' };
  const known = state.asking.get(key);
  if (known) return known;
  const asked = (async (): Promise<Result<StoredOffer[]>> => {
    const answer = await askPaid('hand', (k) => ignavOnSale(k, legs));
    if ('why' in answer) return answer;
    const offers = answer.value.sort((a, b) => cost(a) - cost(b));
    const data = { offers: JSON.stringify(offers), askedAt: now };
    await retryWrite(() => prisma.flightSearch.upsert({ where: { legs: key }, update: data, create: { legs: key, ...data } }));
    await retryWrite(() => prisma.flightSearch.deleteMany({ where: { askedAt: { lt: now - KEPT } } }));
    return { value: offers };
  })().finally(() => state.asking.delete(key));
  state.asking.set(key, asked);
  return asked;
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** The best first, by price and time. */
export async function flightsOnSale(legs: Leg[], now = nowSec()): Promise<{ offers: FlightOffer[] } | { why: WhyNot }> {
  const found = await search(legs, now);
  return 'why' in found ? found : { offers: found.value.slice(0, MOST).map(({ euros, name, legs }) => ({ euros, name, legs })) };
}

/** Where the flights with these numbers are sold now; none: they aren't on sale any more. `lines`: "TP 1234+LH 1400", one for each way. */
export async function sellersOf(legs: Leg[], lines: string[], now = nowSec()): Promise<{ sellers: Seller[] } | { why: WhyNot }> {
  const found = await search(legs, now);
  if ('why' in found) return found;
  const offer = found.value.find((o) => o.legs.map((l) => l.lines.join('+')).join() === lines.join());
  if (!offer?.id) return { sellers: [] };
  const answer = await askPaid('hand', (key) => ignavSellers(key, offer.id!, legs.length));
  return 'why' in answer ? answer : { sellers: answer.value };
}
