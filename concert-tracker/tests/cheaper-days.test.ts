/**
 * Days near those of a trip on which its flights cost less (#392). No database.
 *
 *   npx tsx tests/cheaper-days.test.ts
 */
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey } from '@/lib/concertDates';
import { canCompare, cheaperDays, daysChanged, daysWithFlight, openFlights, otherDaysFor, whatChanges, type DayPrices, type End } from '@/lib/trips/cheaperDays';
import type { City } from '@/lib/trips/rides';
import { DEFAULT_LIMITS, type Plan, type TripConcert, type TripRules, type Way } from '@/lib/trips/rules';
import type { PaidStay } from '@/lib/trips/stays';
import type { Ticket } from '@/lib/trips/tickets';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const d = (key: string) => parseDayKey(key)!;
const city = (key: number, name: string, lat: number, lon: number): City => ({ key, name, country: 'xx', countryName: 'Land', lat, lon });
const [WIEN, PRAHA] = [city(1, 'Wien', 48.2082, 16.3738), city(2, 'Praha', 50.0755, 14.4378)];
const way = (to: string, more: Partial<Way> = {}): Way => ({ by: 'air', hours: 3.5, hoursOut: 3.5, euros: 70, basis: 'fare', from: 'LIS', to, lands: null, airportKm: 18, fareDays: null, ahead: 0, ...more });
const show = (id: number, day: string, where: City, w: Way): TripConcert => ({
  id, who: `Band ${id}`, what: null, day: d(day), last: d(day), city: where, venue: 'Hall', status: 'NONE', delisted: false, acts: [{ id, favorite: false, plays: 100 }], ticket: null, way: w,
});
const RULES = { ...DEFAULT_LIMITS, nightEuros: 50, nearHours: 4, today: d('2027-01-04'), going: [], visas: null } as TripRules;
/** Saturday, 6 February, to Sunday, the 14th; the ride is on the 11th. */
const plan: Plan = { out: d('2027-02-06'), back: d('2027-02-14'), picks: [show(1, '2027-02-10', WIEN, way('VIE')), show(2, '2027-02-12', PRAHA, way('PRG'))] };
/** From the third to the ninth, and from the eleventh to the 17th. */
const days = (first: string, ...list: (number | null)[]): DayPrices => Object.fromEntries(list.flatMap((p, i) => (p === null ? [] : [[concertDayKey(d(first) + i * DAY), p]])));
const [OUT, BACK] = [days('2027-02-03', 200, 200, 200, 200, 200, 200, 200), days('2027-02-11', 200, 200, 200, 200, 200, 200, 200)];
const with_ = (list: DayPrices, day: string, price: number): DayPrices => ({ ...list, [day]: price });
type More = Partial<TripRules> & { tickets?: Ticket[]; stays?: PaidStay[] };
const found = (there: DayPrices | null, back: DayPrices | null, more: More = {}, p = plan) =>
  cheaperDays(p, { there, back }, { ...RULES, tickets: [], stays: [], ...more }).map((c) => [concertDayKey(c.days.out).slice(8), concertDayKey(c.days.back).slice(8), Math.round(c.saved)]);

console.log('Which flights:');
const open = (more: More = {}, p = plan) => { const { there, back } = openFlights(p, { ...RULES, tickets: [], ...more }); return [there, back].map((f) => f && `${f.from}-${f.to} ${concertDayKey(f.day)}`); };
eq(open(), ['LIS-VIE 2027-02-06', 'PRG-LIS 2027-02-14'], 'there into one city, and home from another');
eq(open({ today: d('2027-02-06') }), [null, 'PRG-LIS 2027-02-14'], 'not one of today, or before');
eq(open({}, { ...plan, picks: [show(1, '2027-02-10', WIEN, way('VIE', { by: 'land', from: null, to: null }))] }), [null, null], 'none by land');
const flight = (end: 'there' | 'back'): Ticket => ({ by: 'air', euros: 90, name: null, link: null, legs: [{
  ...(end === 'there' ? { start: 'home', end: 1, day: plan.out } : { start: 2, end: 'home', day: plan.back }), leaves: '10:00', arrives: '14:00', nights: 0, minutes: 240, changes: 0, from: '', to: '', lines: ['TP 1'],
}] } as Ticket);
eq([open({ tickets: [flight('there')] }), open({ tickets: [flight('there'), flight('back')] }), open({}, { ...plan, picks: [] })], [[null, 'PRG-LIS 2027-02-14'], [null, null], [null, null]], 'none that is chosen already');

console.log('Cheaper:');
eq(found(OUT, BACK), [], 'the same price every day: a shorter trip would save nights, but that is no cheaper flight');
eq(found(with_(OUT, '2027-02-05', 60), BACK), [['05', '14', 90]], '€140 less for the flight, a night more');
eq(found(with_(OUT, '2027-02-08', 120), BACK), [['08', '14', 80]], '€80 less; that there are two nights fewer isn’t counted');
eq(found(with_(OUT, '2027-02-05', 110), BACK), [], '€90 less, but €50 for the night: €40 of €400 aren’t worth it');
eq(found(with_(OUT, '2027-02-05', 60), with_(BACK, '2027-02-15', 50)), [['05', '15', 190], ['06', '15', 100], ['05', '14', 90]], 'both ways, and each by itself');
eq(found(with_(OUT, '2027-02-05', 60), with_(BACK, '2027-02-15', 135)), [['05', '14', 90]], 'both only when that saves enough more');
eq(found({ '2027-02-05': 10 }, BACK), [], 'without a price for the day as it is, nobody knows');
eq([found(null, with_(BACK, '2027-02-13', 100)), found(null, null)], [[['06', '13', 100]], []], 'one way is known');
eq(found(with_(OUT, '2027-02-02', 1), BACK), [], 'not four days earlier');

console.log('Never:');
eq(found(with_(OUT, '2027-02-09', 10), BACK, {}, { ...plan, picks: [show(1, '2027-02-09', WIEN, way('VIE')), plan.picks[1]] }), [], 'on the day of the first concert: nobody knows the hour');
eq(found(OUT, with_(BACK, '2027-02-12', 10)), [], 'before the last one is over');
eq(found(with_(OUT, '2027-02-04', 10), BACK, { today: d('2027-02-04') }), [], 'today');
eq(found(with_(OUT, '2027-02-04', 10), BACK, { maxDays: 9 }), [], 'longer than the user’s limit');
eq(found(with_(OUT, '2027-02-05', 10), BACK, { going: [{ id: 9, who: 'Z', city: 'Lisbon', day: d('2027-02-05'), last: d('2027-02-05'), atHome: true }] }), [], 'over a concert the user is going to at home');
const bed: PaidStay = { city: 1, from: plan.out, to: d('2027-02-11'), price: { amount: 100, currency: 'EUR' } };
eq([found(with_(OUT, '2027-02-05', 10), BACK, { stays: [bed] }), found(OUT, with_(BACK, '2027-02-15', 10), { stays: [bed] })], [[], [['06', '15', 140]]], 'when housing with a price is for other nights then; the rest may change');

const at = (key: string, id: number) => ({ id, who: 'Z', city: 'Lisbon', day: d(key), last: d(key), atHome: false });
eq(found(with_(OUT, '2027-02-07', 10), with_(BACK, '2027-02-15', 10), { going: [at('2027-02-06', 8), at('2027-02-15', 9)] }).filter(([, back]) => back === '15'), [], 'over another concert, also when one that is missed now no longer is');
eq(found(with_(OUT, '2027-02-05', 10), BACK, { stays: [bed, { ...bed, from: d('2027-02-05') }] }), [], 'when a price of housing no longer fits, also when another one does then');
eq([found(with_(OUT, '2027-02-05', 10), with_(BACK, '2027-02-15', 10), { maxDays: 7 }), found(null, with_(BACK, '2027-02-13', 10), { maxDays: 7 })], [[], [['06', '13', 190]]], 'a trip over the limit as long or longer, only shorter');
const begun = { ...plan, picks: [show(1, '2027-02-07', WIEN, way('VIE'))] };
eq(found(null, with_(BACK, '2027-02-12', 10), { today: d('2027-02-12') }, begun), [], 'home today, from a trip that has begun');
const early: Ticket = { ...flight('there'), legs: [{ ...flight('there').legs[0], day: d('2027-02-05') }] };
eq(found(with_(OUT, '2027-02-05', 10), BACK, { tickets: [early] }), [], 'days for which a flight is chosen: it costs what it costs');

const twoFares: Plan = { ...plan, picks: [show(1, '2027-02-10', WIEN, way('VIE', { fareDays: { out: d('2027-02-06'), back: d('2027-02-14') } })), show(3, '2027-02-11', WIEN, way('BTS', { fareDays: { out: d('2027-02-05'), back: d('2027-02-14') } }))] };
const routeOn = (out: string) => openFlights({ ...twoFares, out: d(out) }, { ...RULES, tickets: [] }).there?.to;
eq([routeOn('2027-02-06') === routeOn('2027-02-05'), found(with_(OUT, '2027-02-05', 10), BACK, {}, twoFares).length], [false, 0], 'days for which one would fly to another airport: that price isn’t known');

console.log('Nothing to compare:');
const both_ = openFlights(plan, { ...RULES, tickets: [] });
eq([{ there: OUT, back: null }, { there: {}, back: {} }, { there: { '2027-02-06': 90 }, back: null }, { there: { '2027-02-05': 90 }, back: null }, { there: { '2027-02-06': 90, '2027-02-02': 9 }, back: null }, { there: {}, back: BACK }].map((p) => canCompare(both_, p)),
  [true, false, false, false, false, true], 'without a price of the day as it is and of one near it');

console.log('A day without a flight:');
const near = (end: End, prices: DayPrices, more: More = {}, p = plan) => {
  const rules = { ...RULES, tickets: [], stays: [], ...more };
  const found = daysWithFlight([{ flight: openFlights(p, rules)[end]!, prices }], end, otherDaysFor(p, end, rules) ?? []);
  return found && found.map((n) => `${concertDayKey(end === 'there' ? n.days.out : n.days.back).slice(8)} €${n.price}`);
};
const weekdays = { '2027-02-01': 43, '2027-02-03': 47, '2027-02-05': 51, '2027-02-08': 43, '2027-02-10': 43 };
eq(near('there', weekdays), ['03 €47', '05 €51', '08 €43'], 'the nearest that have one, by date; not on the day of the first concert, nor further away');
eq(near('there', { ...weekdays, '2027-02-06': 90 }), null, 'nothing to say when there is one');
eq(near('there', { ...weekdays, '2027-02-04': 60, '2027-02-07': 60 }), ['05 €51', '07 €60', '08 €43'], 'three of them; of two as near the cheaper one');
eq([near('there', {}), near('there', { '2027-02-10': 43 })], [[], []], 'none near');
eq(near('back', { '2027-02-12': 80, '2027-02-13': 70, '2027-02-15': 60 }), ['13 €70', '15 €60'], 'the way back: not before the last concert is over');
eq(near('there', weekdays, { maxDays: 9 }), ['08 €43'], 'not for a trip over the limit');
eq([otherDaysFor(plan, 'there', { ...RULES, tickets: [], stays: [], today: plan.out }), otherDaysFor({ ...plan, picks: [] }, 'back', { ...RULES, tickets: [], stays: [] })], [null, null], 'none on the day itself, and without a concert');
eq([false, true].map((any) => otherDaysFor(twoFares, 'there', { ...RULES, tickets: [], stays: [] }, any)!.some((n) => n.out === d('2027-02-05'))), [false, true], 'a day with another airport only when one looks for flights of an airport oneself');
eq(otherDaysFor(plan, 'there', { ...RULES, tickets: [early], stays: [] }, true)!.some((n) => n.out === d('2027-02-05')), false, 'never a day for which a flight is chosen already');

{
  const rules = { ...RULES, tickets: [], stays: [] };
  const flight = openFlights(plan, rules).there!;
  const other = { ...flight, to: 'BTS' };
  const of = (prices: DayPrices) => daysWithFlight([{ flight, prices: weekdays }, { flight: other, prices }], 'there', otherDaysFor(plan, 'there', rules)!)?.map((n) => `${concertDayKey(n.day).slice(8)} ${n.flight.to} €${n.price}`);
  eq(of({ '2027-02-05': 30, '2027-02-07': 60 }), ['05 BTS €30', '07 BTS €60', '08 VIE €43'], 'of several airports the nearest days, each with its cheapest one');
  eq(of({ '2027-02-06': 99 }), undefined, 'nothing to say when one of them has a flight that day');
  eq(daysWithFlight([], 'there', otherDaysFor(plan, 'there', rules)!), null, 'nor when none could be looked at');
}

console.log('In words:');
const [both, back, there] = cheaperDays(plan, { there: with_(OUT, '2027-02-05', 60), back: with_(BACK, '2027-02-15', 50) }, { ...RULES, tickets: [], stays: [] });
eq([both, back, there].map((c) => daysChanged(c.days, plan)), ['Leave Fri 5 Feb, return Mon 15 Feb', 'Return Mon 15 Feb', 'Leave Fri 5 Feb'], 'the days');
eq([whatChanges(both), whatChanges(there)], ['The flights cost about €290 less, 2 more nights about €100 more. Fri 5 Feb and Mon 15 Feb are work days.', 'The flights cost about €140 less, 1 more night about €50 more. Fri 5 Feb is a work day.'], 'what else changes');
const shorter = cheaperDays(plan, { there: with_(OUT, '2027-02-07', 100), back: null }, { ...RULES, tickets: [], stays: [] })[0];
eq(whatChanges(shorter), 'The flights cost about €100 less, 1 fewer night about €50 less.', 'a shorter trip');

console.log(failed === 0 ? '\nAll good.' : `\n${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
