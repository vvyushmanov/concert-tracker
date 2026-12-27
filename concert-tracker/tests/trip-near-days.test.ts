/**
 * Concerts just before and after a trip's days (#406). No database.
 *
 *   npx tsx tests/trip-near-days.test.ts
 */
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey } from '@/lib/concertDates';
import { nearConcerts } from '@/lib/trips/nearDays';
import { fareKey, type Fare } from '@/lib/trips/fares';
import type { City } from '@/lib/trips/rides';
import { DEFAULT_LIMITS, versionOf, type Plan, type TripConcert, type TripRules, type Way } from '@/lib/trips/rules';
import type { PaidStay } from '@/lib/trips/stays';
import type { Ticket } from '@/lib/trips/tickets';
import { entries } from '@/lib/trips/visas';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const d = (key: string) => parseDayKey(`2027-02-${key}`)!;
const city = (key: number, name: string, lat: number, lon: number): City => ({ key, name, country: 'xx', countryName: 'Land', lat, lon });
const [WIEN, PRAHA, OSLO] = [city(1, 'Wien', 48.2082, 16.3738), city(2, 'Praha', 50.0755, 14.4378), city(3, 'Oslo', 59.91, 10.75)];
const way = (to: string): Way => ({ by: 'air', hours: 3.5, hoursOut: 3.5, euros: 70, basis: 'fare', from: 'LIS', to, lands: null, airportKm: 18, fareDays: null, ahead: 0 });
const AIRPORT = new Map([[1, 'VIE'], [2, 'PRG'], [3, 'OSL']]);
const show = (id: number, day: string, where = WIEN, more: Partial<TripConcert> = {}): TripConcert => ({
  id, who: `Band ${id}`, what: null, day: d(day), last: d(day), city: where, venue: 'Hall', status: 'NONE', delisted: false, acts: [{ id, favorite: false, plays: 100 }], ticket: null, way: way(AIRPORT.get(where.key)!), ...more,
});
type More = Partial<TripRules> & { fare?: Fare | null; tickets?: Ticket[]; stays?: PaidStay[] };
const RULES = { ...DEFAULT_LIMITS, nightEuros: 50, nearHours: 4, today: d('01') - 30 * DAY, going: [], visas: null, tickets: [], stays: [] };
const near = (list: TripConcert[], plan: Plan, more: More = {}, waiting: TripConcert[] = [], also: TripConcert[] = []) =>
  nearConcerts([...plan.picks, ...list, ...also], plan, { ...RULES, ...more }, waiting).map((n) => `${n.concert.id}: ${concertDayKey(n.plan.out).slice(8)}-${concertDayKey(n.plan.back).slice(8)} ${n.plan.picks.map((c) => c.id).join()} ${n.extra}`);

/** Sunday, the 7th: from Saturday, the 6th, to Sunday, the 14th. */
const sunday = show(1, '07');
const week = versionOf('week', [show(2, '04', WIEN, { acts: [{ id: 2, favorite: true, plays: 900 }] }), sunday], RULES, [sunday]).plan!;
eq([concertDayKey(week.out), concertDayKey(week.back), week.picks.length], ['2027-02-06', '2027-02-14', 1], 'a week around a Sunday begins the day before');

console.log('\nwith as many days');
eq(near([show(2, '04')], week), ['2: 03-11 2,1 0'], 'three days before: the whole trip is earlier');
eq(near([show(2, '16')], { ...week, picks: [show(1, '12')] }), ['2: 09-17 1,2 0'], 'two days after: the whole trip is later');
eq(near([show(2, '04')], { ...week, picks: [sunday, show(3, '12')] }), ['2: 03-13 2,1,3 100'], 'only as far as the last concert allows: two nights more');
eq(near([show(2, '16')], { ...week, picks: [show(3, '08'), show(1, '12')] }), ['2: 07-17 3,1,2 100'], 'and the first one');
eq(near([show(2, '04')], { ...week, picks: [sunday, show(3, '12')] }, { maxDays: 9 }), [], 'not longer than the user’s limit');

console.log('\nwhich');
const far = { ...way('VIE'), hours: 6, hoursOut: 6 };
eq(near([show(2, '06', WIEN, { way: far })], week), ['2: 05-13 2,1 0'], 'on the day one leaves, when the way is too long for that evening');
eq(near([show(2, '10')], week), [], 'not one of these days: that is in the list below');
eq(near([show(2, '16')], week), ['2: 06-17 1,2 150'], 'after them; one doesn’t leave on the day of the first concert for it');
eq(near([show(2, '04', OSLO)], week), [], 'not where no ride goes');
eq(near([show(2, '04', PRAHA)], week).map((t) => t.slice(0, 12)), ['2: 03-11 2,1'], 'in another city, with days in between');
eq(near([show(2, '10', PRAHA)], { out: d('05'), back: d('10'), picks: [show(1, '09')] }), [], 'not when the ride is too long for a work day');
eq(near([show(2, '04', WIEN, { delisted: true }), show(3, '04', WIEN, { acts: [{ id: 1, favorite: false, plays: 100 }] })], week), [], 'not one that vanished, nor the same band again');
eq(near([show(2, '04'), show(3, '03', WIEN, { acts: [{ id: 3, favorite: true, plays: 900 }] })], week).map((t) => t[0]), ['3', '2'], 'the best first');
eq(near([show(2, '04')], { ...week, picks: [] }), [], 'nothing without a concert');
eq(near([show(2, '04')], week, { today: d('03') }), [], 'not when one had to leave today');
eq(near([show(2, '16')], { ...week, picks: [show(1, '12')] }, { today: d('08') }), ['2: 06-17 1,2 150'], 'after the days of a trip that has begun: one can stay longer, but not leave later');
eq([near([show(2, '21')], { ...week, picks: [show(1, '12')] }), near([show(2, '22')], { ...week, picks: [show(1, '12')] })], [['2: 11-22 1,2 150'], []], 'a week after them, not more');
eq(near([show(2, '16')], { ...week, picks: [show(1, '12')] }, {}, [show(4, '15', WIEN)]), [], 'not when one of the trip that was put off would be in it again, too');
eq(near([show(2, '16')], { ...week, picks: [show(1, '12')] }, {}, [show(4, '12', WIEN)]).length, 1, 'but when that one is on the same evening as another of the trip, it stays out');
eq(near([], { ...week, picks: [show(1, '12')] }, {}, [show(4, '16', WIEN)], [show(4, '16', WIEN)]).length, 1, 'but that one itself');

console.log('\nwhat stays');
const leg = (start: 'home' | number, end: 'home' | number, day: number) => ({ start, end, day, leaves: '10:00', arrives: '14:00', nights: 0, minutes: 240, changes: 0, from: '', to: '', lines: ['TP 1'] });
const ticket = (...legs: ReturnType<typeof leg>[]) => ({ by: 'air', euros: 90, name: null, link: null, legs } as unknown as Ticket);
eq(near([show(2, '04')], week, { tickets: [ticket(leg('home', 1, week.out))] }), [], 'the flight there is chosen: nothing before it');
eq(near([show(2, '04')], week, { tickets: [ticket(leg(1, 'home', week.back))] }), ['2: 03-14 2,1 150'], 'the flight back is chosen: that day stays');
eq(near([show(2, '04')], week, { going: [{ id: 9, who: 'X', city: 'Lisboa', day: d('03'), last: d('03'), atHome: true }] }), [], 'not over a concert the user is going to at home');

console.log('\nborders');
const entry = entries('xx', { at: { word: 'free', days: null }, de: { word: 'free', days: null } } as never, { de: { say: 'visa', until: null, weeks: 4 } } as never, null);
const visas = Object.fromEntries(['at', 'de'].map((code) => [code, entry(code, code)]));
const inCountry = (c: TripConcert, country: string) => ({ ...c, city: { ...c.city, country } });
const [there, other] = [{ ...week, picks: [inCountry(sunday, 'at')] }, inCountry(show(2, '04', PRAHA), 'de')];
eq(nearConcerts([other], there, { ...RULES, visas }).map((n) => n.visa?.state ?? ''), ['need'], 'another country says what it takes');

const mine = (until: string) => Object.fromEntries(['at', 'xx'].map((code) => [code, entries('xx', { at: { word: 'visa', days: null } } as never, { at: { say: 'have', until: d(until), weeks: null } } as never, null)('at', 'at')]));
const later = { ...week, picks: [inCountry(show(1, '12'), 'at')] };
const states = (until: string) => nearConcerts([inCountry(show(2, '16'), 'at')], later, { ...RULES, visas: mine(until) }).map((n) => n.visa?.state ?? '');
eq([states('17'), states('15')], [[''], ['late']], 'a visa that would end before the trip is said');

console.log('\nthe price');
const fare: Fare = { key: fareKey(week), live: true, prices: [{ day: RULES.today, euros: 100 }], looked: RULES.today };
eq(near([show(2, '04')], week, { fare }), ['2: 03-11 2,1 40'], 'against the sum on the page: these flights cost €100, for other days there is only the estimate of €140');

console.log(failed ? `\n${failed} failed` : '\nAll good');
process.exit(failed ? 1 : 0);
