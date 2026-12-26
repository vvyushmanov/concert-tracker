/**
 * What a flight costs on the days around that of a trip (#392), docs/FLIGHTS.md: the lowest price of a single ticket
 * for each. One request to Ignav covers a month, so it is asked for at once and kept a day, for everybody, and the
 * user can try out other days without another one. With a daily limit of its own. Server only.
 */
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey, serverToday } from '@/lib/concertDates';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { AROUND, type DayPrices } from '@/lib/trips/cheaperDays';
import { askPaid, type WhyNot } from './onSale';
import { LAST_DAY_AHEAD } from './rules';
import { ignavDays, type Leg } from './sources';

const KEPT = DAY;
/** The most Ignav takes. */
const DAYS = 31;

/** Of all days from `first` to `last`; one without a price isn't there. */
export interface MonthOfPrices {
  first: number;
  last: number;
  prices: DayPrices;
  /** Unix seconds. */
  seenAt: number;
}
type Answer = MonthOfPrices | { why: WhyNot };

/** On globalThis, for all of this server: each month is asked for once, however many wait. */
const asking = ((globalThis as { __dayPrices?: Map<string, Promise<Answer>> }).__dayPrices ??= new Map());

export async function pricesAround({ from, to, day }: Leg, now = Math.floor(Date.now() / 1000)): Promise<Answer> {
  const at = parseDayKey(day)!;
  const [tomorrow, end] = [serverToday(now) + DAY, serverToday(now) + (LAST_DAY_AHEAD - 1) * DAY];
  if (at > end) return { why: 'later' };
  const route = { origin: from, destination: to };
  const known = await prisma.flightDays.findFirst({
    where: { ...route, firstDay: { lte: Math.max(at - AROUND * DAY, tomorrow) }, lastDay: { gte: Math.min(at + AROUND * DAY, end) }, askedAt: { gt: now - KEPT } }, orderBy: { askedAt: 'desc' },
  });
  if (known) return { first: known.firstDay, last: known.lastDay, prices: JSON.parse(known.prices), seenAt: known.askedAt };

  const first = Math.max(tomorrow, at - Math.floor(DAYS / 2) * DAY);
  const last = Math.min(first + (DAYS - 1) * DAY, end);
  const key = `${from} ${to} ${first}`;
  const waiting = asking.get(key);
  if (waiting) return waiting;
  const asked = (async (): Promise<Answer> => {
    const answer = await askPaid('days', (k) => ignavDays(k, from, to, concertDayKey(first), concertDayKey(last)));
    if ('why' in answer) return answer;
    const prices = Object.fromEntries(answer.value.map((d) => [d.day, d.price]));
    const data = { lastDay: last, prices: JSON.stringify(prices), askedAt: now };
    await retryWrite(() => prisma.flightDays.upsert({ where: { origin_destination_firstDay: { ...route, firstDay: first } }, update: data, create: { ...route, firstDay: first, ...data } }));
    await retryWrite(() => prisma.flightDays.deleteMany({ where: { askedAt: { lte: now - KEPT } } }));
    return { first, last, prices, seenAt: now };
  })().finally(() => asking.delete(key));
  asking.set(key, asked);
  return asked;
}
