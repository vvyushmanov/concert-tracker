/**
 * Where one sleeps on a trip, what was paid for it, and prices in other currencies (#391). No database.
 *
 *   npx tsx tests/trip-stays.test.ts
 */
import { concertDayKey, parseDayKey } from '@/lib/concertDates';
import { ALWAYS, CURRENCIES, currencyName, currencyOf, moneyText, offered, parseCurrencies, parseMoney, toEuros } from '@/lib/currencies';
import { costsOf, housingBasis } from '@/lib/trips/costs';
import type { City } from '@/lib/trips/rides';
import { DEFAULT_LIMITS, type Plan, type TripConcert, type TripRules, type Way } from '@/lib/trips/rules';
import type { Ticket } from '@/lib/trips/tickets';
import { leftOut, looseStays, MAX_STAYS, nightsOf, paidFor, parseStays, placeOf, readStays, staysOf, storeStays, withStay, type PaidStay } from '@/lib/trips/stays';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const d = (key: string) => parseDayKey(key)!;

console.log('Currencies:');
eq([currencyOf('GE'), currencyOf('pt'), currencyOf('bg'), currencyOf('zz')], ['GEL', 'EUR', 'EUR', null], 'of a country');
eq([CURRENCIES.filter((c) => currencyName(c) === c), new Set(CURRENCIES).size === CURRENCIES.length], [[], true], 'each has a name, and is there once');
eq(offered(['ge', 'pt', 'GE'], ['PLN', 'USD'], 'TRY'), [...ALWAYS, 'GEL', 'PLN', 'TRY'], 'offered: those for everybody, of the countries, one’s own, and the chosen one, each once');
eq([parseMoney({ amount: 380.505, currency: 'GEL' }), parseMoney({ amount: 0, currency: 'EUR' }), parseMoney({ amount: NaN, currency: 'EUR' }), parseMoney({ amount: '5', currency: 'EUR' }), parseMoney({ amount: 5, currency: 'gel' }), parseMoney(null)], [{ amount: 380.51, currency: 'GEL' }, { amount: 0, currency: 'EUR' }, null, null, null, null], 'what is a price');
eq([parseCurrencies(['PLN', 'PLN']), parseCurrencies(['XXX']), parseCurrencies('PLN')], [['PLN'], null, null], 'what is a list of them');
const RATES = { GEL: 2.5 };
eq([toEuros({ amount: 100, currency: 'GEL' }, RATES), toEuros({ amount: 100, currency: 'EUR' }, undefined), toEuros({ amount: 100, currency: 'PLN' }, RATES)], [40, 100, null], 'in euros');
eq([moneyText({ amount: 380.5, currency: 'GEL' }, RATES), moneyText({ amount: 380.5, currency: 'GEL' }, {}), moneyText({ amount: 66.4, currency: 'EUR' }, RATES)].map((s) => s.replace(/\u00a0/g, ' ')), ['GEL 380.50 (~€152)', 'GEL 380.50', '€66.40'], 'as it is shown');

console.log('Nights:');
const city = (key: number, name: string, lat: number, lon: number): City => ({ key, name, country: 'xx', countryName: 'Land', lat, lon });
const [WIEN, PRAHA] = [city(1, 'Wien', 48.2082, 16.3738), city(2, 'Praha', 50.0755, 14.4378)];
const way: Way = { by: 'air', hours: 3.5, hoursOut: 3.5, euros: 70, basis: 'fare', from: 'LIS', to: 'VIE', lands: null, airportKm: 18, fareDays: null, ahead: 0 };
const show = (id: number, day: string, where: City, venue = 'Hall'): TripConcert => ({
  id, who: `Band ${id}`, what: null, day: d(day), last: d(day), city: where, venue, status: 'NONE', delisted: false,
  acts: [{ id, favorite: false, plays: 100 }], ticket: { amount: 30, currency: 'EUR' }, way,
});
const RULES: TripRules = { ...DEFAULT_LIMITS, nightEuros: 70, nearHours: 4, today: d('2027-01-04'), going: [], visas: null, rates: RATES };
/** Saturday to Sunday a week later; the ride is on the evening of Thursday, 11 February. */
const plan: Plan = { out: d('2027-02-06'), back: d('2027-02-14'), picks: [show(1, '2027-02-10', WIEN), show(2, '2027-02-12', PRAHA), show(3, '2027-02-13', PRAHA, 'Club')] };
const stays = staysOf(plan, RULES);
eq(stays.map((s) => [s.place.name, concertDayKey(s.from), concertDayKey(s.to), nightsOf(s), s.concerts.map((c) => c.id)]), [['Wien', '2027-02-06', '2027-02-11', 5, [1]], ['Praha', '2027-02-11', '2027-02-14', 3, [2, 3]]] as any, 'in each city, from the ride there to the ride on');
eq(stays.reduce((n, s) => n + nightsOf(s), 0), costsOf(plan, RULES).nights, 'all nights of the trip, none twice');
eq(staysOf({ ...plan, picks: [] }, RULES), [], 'without concerts nobody knows where');
eq([placeOf(stays[0]).venue, placeOf(stays[1]).venue, placeOf(stays[1]).cityMapping.originalCity], ['Hall', '', 'Praha'], 'near the venue when there is one, else in the city');

/** A flight there on 6 February, or a train on the 11th. */
const on = (by: Ticket['by'], nights: number, arrives: string): Ticket => {
  const leg = by === 'air' ? { start: 'home' as const, end: 1, day: d('2027-02-06') } : { start: 1, end: 2, day: d('2027-02-11') };
  return { by, euros: 50, name: null, link: null, legs: [{ ...leg, leaves: '20:00', arrives, nights, minutes: null, changes: null, from: '', to: '', lines: [] }] };
};
const nightsWith = (...tickets: Ticket[]) => [...staysOf(plan, { ...RULES, tickets }).map(nightsOf), costsOf(plan, { ...RULES, tickets }).nights, costsOf(plan, { ...RULES, tickets }).housing];
eq([nightsWith(), nightsWith(on('air', 0, '23:50')), nightsWith(on('air', 1, '02:10')), nightsWith(on('air', 1, '14:00')), nightsWith(on('land', 1, '07:30')), nightsWith(on('air', 2, '03:00'), on('land', 1, '07:30'))],
  [[5, 3, 8, 560], [5, 3, 8, 560], [5, 3, 8, 560], [4, 3, 7, 490], [5, 2, 7, 490], [4, 2, 6, 420]], 'a night on the way needs no bed, one that ends there at two in the morning does');

console.log('What was paid:');
const [wien, praha] = stays;
const paid = withStay([], wien, { amount: 500, currency: 'GEL' });
eq(paid, [{ city: 1, from: wien.from, to: wien.to, price: { amount: 500, currency: 'GEL' } }], 'for these nights');
eq([paidFor(wien, paid)?.price.amount, paidFor(praha, paid), withStay(paid, wien, { amount: 9, currency: 'EUR' }).map((s) => s.price.amount), withStay(paid, wien, null)], [500, null, [9], []], 'found, replaced and removed');
eq([costsOf(plan, RULES).housing, costsOf(plan, { ...RULES, stays: paid }).housing], [560, 410], 'GEL 500 are €200, and three nights at the usual €70');
const unknown: PaidStay[] = withStay(paid, praha, { amount: 100, currency: 'PLN' });
const costs = costsOf(plan, { ...RULES, stays: unknown });
eq([costs.housing, costs.unrated], [410, [{ amount: 100, currency: 'PLN' }]], 'without a rate the usual price stays, and it is said');
eq([[], paid, unknown, withStay(paid, praha, { amount: 0, currency: 'EUR' })].map((s) => housingBasis(plan, { ...RULES, stays: s })), ['Housing is your usual €70 a night.', 'Housing costs what you entered, and your usual €70 a night for the rest.', 'Housing costs what you entered, and your usual €70 a night for the rest.', 'Housing costs what you entered.'], 'what it is based on; a bed for nothing is a price, too');
const longer: Plan = { ...plan, out: plan.out - 86_400 };
eq([looseStays(staysOf(longer, RULES), paid), costsOf(longer, { ...RULES, stays: paid }).housing, looseStays(stays, paid)], [paid, 630, []], 'a day more: it is for other nights, and not counted');

const night = [on('air', 0, '23:50')];
const out = (before: Plan, was: Ticket[], after: Plan, is: Ticket[]) => leftOut({ plan: before, tickets: was }, { plan: after, tickets: is }, RULES, paid);
eq([out(plan, night, longer, night), out(plan, night, { ...plan, back: plan.back + 86_400 }, night), out(longer, night, plan, night)], [['Flight', 'housing in Wien'], [], []], 'a change says what it leaves out');
eq([out(plan, night, plan, []), out(plan, [], plan, night), out(plan, [], plan, [on('air', 1, '14:00')])], [[], [], ['housing in Wien']], 'also one of the tickets: a night on the way needs no bed');
eq([costsOf(longer, { ...RULES, tickets: [on('air', 0, '23:50')], stays: paid }).loose, costsOf(plan, { ...RULES, tickets: [on('air', 0, '23:50')], stays: paid }).loose], [[{ amount: 50, currency: 'EUR' }, { amount: 500, currency: 'GEL' }], []], 'and the costs what was paid for it');

console.log('Stored:');
eq([readStays(storeStays(unknown)), storeStays([]), readStays(null), readStays('{'), readStays('[{}]')], [unknown, null, [], [], []] as any, 'and read again');
const [one] = paid;
eq([parseStays([{ ...one, more: 1 }]), parseStays([{ ...one, city: 'Wien' }]), parseStays([{ ...one, to: one.from }]), parseStays([{ ...one, from: one.from + 1 }]), parseStays([{ ...one, price: null }]), parseStays(Array(MAX_STAYS + 1).fill(one)), parseStays({})], [[one], null, null, null, null, null, null], 'only what is one');

console.log(failed === 0 ? '\nAll good.' : `\n${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
