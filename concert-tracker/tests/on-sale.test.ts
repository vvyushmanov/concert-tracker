/**
 * Flights on sale, asked for by somebody who chooses one (#357): one paid request for everybody, a limit of its own, and where a flight is sold.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/on-sale.test.ts
 */
import './require-test-db';
import { concertDayKey, DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { BY_HAND_PER_DAY, paidRequests, requestsByHand } from '@/lib/flights/limits';
import { flightsOnSale, parseLegs, sellersOf } from '@/lib/flights/onSale';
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
const both = (n = 40) => parseLegs(`LIS-VIE-${day(n)},VIE-LIS-${day(n + 7)}`, today)!;

let asked: { path: string; body: any }[] = [];
let status = 200;
/** [price, minutes, number]. */
let flights: [number, number, string][] = [];
let options: unknown[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.host !== 'ignav.com') throw new Error(`unexpected request to ${url.host}`);
  const [path, body] = [url.pathname.split('/').pop()!, JSON.parse(String(init?.body))];
  asked.push({ path, body });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const way = (from: string, to: string, on: string, minutes: number, number: string) => ({ carrier: 'TAP', duration_minutes: minutes, segments: [
    { marketing_carrier_code: 'TP', flight_number: number, departure_airport: from, arrival_airport: to, departure_time_local: `${on}T12:10:00`, arrival_time_local: `${on}T16:40:00` }] });
  const legs = path === 'round-trip' ? [[body.origin, body.destination, body.departure_date], [body.destination, body.origin, body.return_date]] : (body.legs ?? []).map((l: any) => [l.origin, l.destination, l.departure_date]);
  const itineraries = flights.map(([amount, minutes, number]) => {
    const ways = legs.map(([a, b, c]: string[]) => way(a, b, c, minutes, number));
    return { ignav_id: `id-${number}`, price: { amount, currency: 'EUR', status: 'confirmed' }, ...(path === 'round-trip' ? { outbound: ways[0], inbound: ways[1] } : { legs: ways }) };
  });
  return new Response(JSON.stringify(status !== 200 ? {} : path === 'booking-links' ? { booking_options: options } : { itineraries }), { status });
}) as typeof fetch;

async function cleanup() {
  await prisma.setting.deleteMany({ where: { key: 'IGNAV_API_KEY' } });
  await prisma.providerUsage.deleteMany();
  await prisma.providerCooldown.deleteMany({ where: { provider: 'ignav' } });
  await prisma.flightSearch.deleteMany();
}
const numbers = async (legs = both(), at = now) => {
  const found = await flightsOnSale(legs, at);
  return 'why' in found ? found.why : found.offers.map((o) => `${o.euros} ${o.legs.map((l) => l.lines.join('+')).join()}`);
};

async function main() {
  await cleanup();
  console.log('What may be asked:');
  eq(both(), [{ from: 'LIS', to: 'VIE', day: day(40) }, { from: 'VIE', to: 'LIS', day: day(47) }], 'two ways');
  eq([`LIS-VIE-${day(-1)}`, `LIS-LIS-${day(3)}`, `LIS-XQQ-${day(3)}`, `LIS-VIE-${day(9)},VIE-LIS-${day(3)}`, `LIS-VIE-${day(3)},`, '', null].map((t) => parseLegs(t, today)), Array(7).fill(null), 'not in the past, from nowhere, or back before there');

  console.log('Asking:');
  eq([await numbers(), asked.length], ['off', 0], 'without a key nobody is asked');
  await prisma.setting.create({ data: { key: 'IGNAV_API_KEY', value: 'k', valueType: 'string', createdAt: now, updatedAt: now } });
  process.env.FLIGHT_SEARCH_ENABLED = 'false';
  eq([await numbers(), asked.length], ['off', 0], 'nor on a server that must not');
  delete process.env.FLIGHT_SEARCH_ENABLED;
  process.env.FLIGHTS_JOB_ENABLED = 'false'; // that is the job's
  flights = [[200, 500, '1'], [210, 200, '2'], [150, 1500, '3']];
  const twice = await Promise.all([numbers(), numbers()]);
  eq(twice, [['210 TP 2,TP 2', '200 TP 1,TP 1', '150 TP 3,TP 3'], ['210 TP 2,TP 2', '200 TP 1,TP 1', '150 TP 3,TP 3']], 'the best by price and time first');
  eq([asked.map((a) => [a.path, a.body]), (await requestsByHand()).today, (await paidRequests()).today], [[['round-trip', { origin: 'LIS', destination: 'VIE', departure_date: day(40), return_date: day(47), max_stops: 2, market: 'DE' }]], 1, 0], 'one request for two who ask at once, not counted with those of the jobs');
  const stored = await flightsOnSale(both(), now);
  eq('offers' in stored && Object.keys(stored.offers[0]).sort(), ['euros', 'legs', 'name'], 'the browser doesn’t get the source’s own ids');
  await numbers(both(), now + 5 * 3600);
  eq(asked.length, 1, 'kept for hours');
  await numbers(both(), now + 7 * 3600);
  eq([asked.length, await prisma.flightSearch.count()], [2, 1], 'then asked again');
  await numbers([both()[0]]);
  await numbers(parseLegs(`LIS-VIE-${day(40)},PRG-LIS-${day(47)}`, today)!);
  eq(asked.slice(2).map((a) => [a.path, a.body.legs.length]), [['search', 1], ['search', 2]], 'one way, and back from another city');
  eq([await numbers(both(325)), asked.length], ['later', 4], 'not on sale yet: nobody is asked');

  console.log('Where it is sold:');
  asked = [];
  const link = (provider_name: string, amount: number, provider_type = 'third_party', url = `https://example.org/${provider_name}`) => ({ provider_name, provider_type, url, price: { amount, currency: 'EUR' } });
  options = [
    { legs: ['outbound', 'inbound'], links: [link('Shop', 199.6), link('Cheap', 180), link('TAP', 210, 'airline'), link('Bad', 1, 'airline', 'javascript:alert(1)'), link('Dear', 400), link('TAP', 260, 'airline')] },
    { legs: ['inbound'], links: [link('Half', 90)] },
  ];
  const sold = await sellersOf(both(), ['TP 2', 'TP 2'], now);
  eq('sellers' in sold && sold.sellers.map((s) => [s.name, s.euros, s.leg]), [['TAP', 210, null], ['Cheap', 180, null], ['Shop', 200, null], ['Half', 90, 1]], 'the airline first, then the cheapest, and what is for one way only');
  eq(asked, [{ path: 'booking-links', body: { ignav_id: 'id-2' } }], 'by the id of the flight, with one request');
  eq([await sellersOf(both(), ['TP 9', 'TP 9'], now), asked.length], [{ sellers: [] }, 1], 'flights that aren’t on sale any more');

  asked = [];
  flights = [...Array.from({ length: 40 }, (_, i): (typeof flights)[number] => [100 + i, 200, `${10 + i}`]), [900, 200, '99']];
  eq([(await numbers(both(45))).length, 'sellers' in (await sellersOf(both(45), ['TP 99', 'TP 99'], now)), asked.length], [30, true, 2], 'a dear one that isn’t in the list is still found');
  flights = flights.slice(0, 3);

  console.log('No answer:');
  status = 500;
  eq([await numbers(both(50)), await prisma.flightSearch.count({ where: { legs: { contains: day(50) } } })], ['failed', 0], 'isn’t kept as "no flights"');
  status = 200;
  await prisma.providerCooldown.deleteMany({ where: { provider: 'ignav' } });
  eq((await numbers(both(50))).length, 3, 'and is asked for again');
  [status, asked] = [500, []];
  for (const n of [52, 53, 54, 55]) await numbers(both(n));
  eq(asked.length, 3, 'after three failures in a row nobody is asked for a while');
  await prisma.providerCooldown.deleteMany({ where: { provider: 'ignav' } }); // as another key does
  await numbers(both(52));
  eq([asked.length, await prisma.providerCooldown.count({ where: { provider: 'ignav' } })], [4, 0], 'with another key one failure is no pause');
  [status, asked] = [200, []];
  await prisma.providerUsage.updateMany({ where: { provider: 'ignav-by-hand' }, data: { requests: BY_HAND_PER_DAY - 1 } });
  const last = await Promise.all([56, 57, 58, 59].map((n) => numbers(both(n))));
  eq([last.filter((a) => a === 'limit').length, asked.length], [3, 1], 'one is left for today: one of four who ask at once gets it');
  eq([await numbers(both(51)), (await numbers()).length], ['limit', 3], 'enough for today; what is known is still there');
  await cleanup();
  console.log(failed ? `\n${failed} failed` : '\nAll passed');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
