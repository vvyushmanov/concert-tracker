/**
 * What a flight costs on the days around that of a trip (#392): one paid request for a month, kept a day, for everybody.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/day-prices.test.ts
 */
import './require-test-db';
import { concertDayKey, DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { pricesAround } from '@/lib/flights/dayPrices';
import { DAYS_PER_DAY, paidRequests, requestsByHand, requestsForDays } from '@/lib/flights/limits';
import { prisma } from '@/lib/prisma';

const today = serverToday();
const now = today + DAY / 2;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const day = (n: number) => concertDayKey(today + n * DAY);

let asked: { path: string; body: any }[] = [];
let status = 200;
let dates: unknown[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.host !== 'ignav.com') throw new Error(`unexpected request to ${url.host}`);
  asked.push({ path: url.pathname.split('/').pop()!, body: JSON.parse(String(init?.body)) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return new Response(JSON.stringify(status === 200 ? { dates } : {}), { status });
}) as typeof fetch;

async function cleanup() {
  await prisma.setting.deleteMany({ where: { key: 'IGNAV_API_KEY' } });
  await prisma.providerUsage.deleteMany();
  await prisma.providerCooldown.deleteMany({ where: { provider: 'ignav' } });
  await prisma.flightDays.deleteMany();
}
/** The first and last day after today, and the prices; or why there are none. */
const around = async (n: number, at = now, [from, to] = ['LIS', 'VIE']) => {
  const found = await pricesAround({ from, to, day: day(n) }, at);
  return 'why' in found ? found.why : [(found.first - today) / DAY, (found.last - today) / DAY, found.prices];
};
const ranges = () => asked.map(({ body: { departure_date_range: r } }) => [r.start, r.end]);

async function main() {
  await cleanup();
  eq([await around(40), asked.length], ['off', 0], 'without a key nobody is asked');
  await prisma.setting.create({ data: { key: 'IGNAV_API_KEY', value: 'k', valueType: 'string', createdAt: now, updatedAt: now } });
  process.env.FLIGHT_SEARCH_ENABLED = 'false';
  eq([await around(40), asked.length], ['off', 0], 'nor on a server that must not');
  delete process.env.FLIGHT_SEARCH_ENABLED;

  const eur = (amount: number, currency = 'EUR') => ({ amount, currency, status: 'confirmed' });
  dates = [{ departure_date: day(39), price: eur(80.4), status: 'priced' }, { departure_date: day(40), price: null, status: 'no_price' }, { departure_date: day(41), price: eur(70, 'USD'), status: 'priced' }];
  const month = [25, 55, { [day(39)]: 80 }];
  eq(await Promise.all([around(40), around(40)]), [month, month], 'the days with a price in euros');
  eq(asked.map((a) => [a.path, a.body.origin, a.body.destination, a.body.departure_date_range, 'stay_days' in a.body]), [['cheapest-dates', 'LIS', 'VIE', { start: day(25), end: day(55) }, false]], 'one request for two who ask at once, for a month of single tickets');
  eq([(await requestsForDays()).today, (await requestsByHand()).today, (await paidRequests()).today], [1, 0, 0], 'counted by itself');

  eq([await around(28), await around(52), asked.length], [month, month, 1], 'other days of that month need no other request');
  await around(53);
  eq(ranges().slice(1), [[day(38), day(68)]], 'near its end the next one is asked for');
  await around(40, now, ['VIE', 'LIS']);
  eq(asked.length, 3, 'the way back is another one');
  await around(28, now + DAY + 1);
  eq([asked.length, await prisma.flightDays.count()], [4, 1], 'after a day it is asked again, and old ones are gone');

  asked = [];
  await Promise.all([around(200), new Promise((resolve) => setTimeout(resolve, 5)).then(() => around(201))]);
  eq(asked.length, 1, 'nor is the next day asked for while the month is on its way');

  asked = [];
  status = 500;
  const next = around(217); // its month begins at 202, and has the days around 210 too
  await new Promise((resolve) => setTimeout(resolve, 5));
  eq([Array.isArray(await around(210)), await next, asked.length], [true, 'failed', 1], 'what is stored is there at once, also while another month is on its way');
  status = 200;
  await prisma.providerCooldown.deleteMany({ where: { provider: 'ignav' } });

  asked = [];
  await around(2);
  await around(327);
  await around(2);
  eq(ranges(), [[day(1), day(31)], [day(312), day(329)]], 'from tomorrow, and only what is on sale; kept as well');
  eq([await around(340), asked.length], ['later', 2], 'not on sale yet: nobody is asked');

  asked = [];
  status = 500;
  eq(await around(100), 'failed', 'a failure');
  eq(await prisma.flightDays.count({ where: { firstDay: { lte: today + 100 * DAY }, lastDay: { gte: today + 100 * DAY } } }), 0, 'is not stored');
  status = 200;
  await prisma.providerCooldown.deleteMany({ where: { provider: 'ignav' } });
  await prisma.providerUsage.updateMany({ where: { provider: 'ignav-days' }, data: { requests: DAYS_PER_DAY } });
  asked = [];
  eq([await around(100), asked.length], ['limit', 0], 'enough for today');

  await cleanup();
  await prisma.$disconnect();
  console.log(failed === 0 ? '\nAll good.' : `\n${failed} failed.`);
  process.exit(failed === 0 ? 0 : 1);
}
void main();
