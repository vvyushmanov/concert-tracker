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
import { BY_HAND_PER_DAY, BY_HAND_PER_MONTH, countByHand, Guard, requestsByHand } from './limits';
import type { StoredOffer } from './offers';
import { flightsEnabled, LAST_DAY_AHEAD } from './rules';
import { ignavOnSale, ignavSellers, type Answer, type Leg, type Seller } from './sources';
import { offerCost } from './view';

const HOUR = 3_600;
const KEPT = 6 * HOUR;
/** The list one chooses from. */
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

/** On globalThis: they are asked for once in this server, however many wait. */
const asking = ((globalThis as { __onSale?: Map<string, Promise<Result<StoredOffer[]>>> }).__onSale ??= new Map());

async function ask<T>(send: (key: string) => Promise<Answer<T>>): Promise<Result<T>> {
  const { ignav: key } = await flightKeys();
  if (!key || !flightsEnabled()) return { why: 'off' };
  const guard = await Guard.load('ignav');
  if (guard.paused) return { why: 'failed' };
  const used = await requestsByHand();
  if (used.today >= BY_HAND_PER_DAY || used.month >= BY_HAND_PER_MONTH) return { why: 'limit' };
  await countByHand();
  const answer = await send(key);
  await guard.record(answer);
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
  const known = asking.get(key);
  if (known) return known;
  const asked = (async (): Promise<Result<StoredOffer[]>> => {
    const answer = await ask((k) => ignavOnSale(k, legs));
    if ('why' in answer) return answer;
    const best = answer.value.sort((a, b) => cost(a) - cost(b)).slice(0, MOST);
    const data = { offers: JSON.stringify(best), askedAt: now };
    await retryWrite(() => prisma.flightSearch.upsert({ where: { legs: key }, update: data, create: { legs: key, ...data } }));
    await retryWrite(() => prisma.flightSearch.deleteMany({ where: { askedAt: { lt: now - KEPT } } }));
    return { value: best };
  })().finally(() => asking.delete(key));
  asking.set(key, asked);
  return asked;
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** The best first, by price and time. */
export async function flightsOnSale(legs: Leg[], now = nowSec()): Promise<{ offers: FlightOffer[] } | { why: WhyNot }> {
  const found = await search(legs, now);
  return 'why' in found ? found : { offers: found.value.map(({ euros, name, legs }) => ({ euros, name, legs })) };
}

/** Where the flights with these numbers are sold now; none: they aren't on sale any more. `lines`: "TP 1234+LH 1400", one for each way. */
export async function sellersOf(legs: Leg[], lines: string[], now = nowSec()): Promise<{ sellers: Seller[] } | { why: WhyNot }> {
  const found = await search(legs, now);
  if ('why' in found) return found;
  const offer = found.value.find((o) => o.legs.map((l) => l.lines.join('+')).join() === lines.join());
  if (!offer?.id) return { sellers: [] };
  const answer = await ask((key) => ignavSellers(key, offer.id!, legs.length));
  return 'why' in answer ? answer : { sellers: answer.value };
}
