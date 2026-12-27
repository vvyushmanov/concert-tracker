/**
 * Flights, trains and buses the user chose for a trip (#358): which way each is for, and what the trip costs then. No database.
 *
 *   npx tsx tests/trip-tickets.test.ts
 */
import { DAY_SECONDS as DAY, parseDayKey } from '@/lib/concertDates';
import { fromIgnavFlights } from '@/lib/flights/offers';
import { costsOf, ridesBasis, waysBasis } from '@/lib/trips/costs';
import { dayText } from '@/lib/trips/view';
import { fareKey, isWatched, type Fare } from '@/lib/trips/fares';
import { flightLink, transitLink } from '@/lib/trips/links';
import type { City } from '@/lib/trips/rides';
import { DEFAULT_LIMITS, waysOf, type Plan, type TripConcert, type TripRules, type Way } from '@/lib/trips/rules';
import { atWork, chosenFor, isFlight, journeyText, lateFor, linesOf, MAX_TICKETS, likeText, parseTicket, parseTickets, readTickets, rideTicket, storeTickets, ticketName, withTicket, type Ticket, type TicketLeg } from '@/lib/trips/tickets';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const d = (key: string) => parseDayKey(key)!;
const city = (key: number, name: string, lat: number, lon: number): City => ({ key, name, country: 'xx', countryName: '', lat, lon });
const [WIEN, PRAHA] = [city(1, 'Wien', 48.2082, 16.3738), city(2, 'Praha', 50.0755, 14.4378)];
const way: Way = { by: 'air', hours: 3.5, hoursOut: 3.5, euros: 70, basis: 'fare', from: 'LIS', to: 'VIE', lands: null, airportKm: 18, fareDays: null, ahead: 0 };
const show = (id: number, day: string, where: City): TripConcert => ({
  id, who: `Band ${id}`, what: null, day: d(day), last: d(day), city: where, venue: 'Hall', status: 'NONE', delisted: false,
  acts: [{ id, favorite: false, plays: 100 }], ticket: { amount: 30, currency: 'EUR' }, way: { ...way, to: where === WIEN ? 'VIE' : 'PRG' },
});
const RULES: TripRules = { ...DEFAULT_LIMITS, nearHours: 4, today: d('2027-01-04'), going: [], visas: null };
/** Saturday to Sunday a week later; the ride is on the evening of Thursday, 11 February. */
const plan: Plan = { out: d('2027-02-06'), back: d('2027-02-14'), picks: [show(1, '2027-02-10', WIEN), show(2, '2027-02-12', PRAHA)] };
const leg = (start: TicketLeg['start'], end: TicketLeg['end'], day: string, more: Partial<TicketLeg> = {}): TicketLeg =>
  ({ start, end, day: d(day), leaves: '12:10', arrives: '16:40', nights: 0, minutes: 210, changes: 0, from: 'LIS', to: 'VIE', lines: ['TP 1274'], ...more });
const [there, back] = [leg('home', 1, '2027-02-06'), leg(2, 'home', '2027-02-14', { from: 'PRG', to: 'LIS', lines: ['LH 1401', 'LH 1172'], changes: 1 })];
const ride = leg(1, 2, '2027-02-11', { from: 'Wien Hbf', to: 'Praha hl.n.', lines: ['RJX 52'], leaves: '18:10', arrives: '22:10', minutes: 240 });
const ticket = (legs: TicketLeg[], more: Partial<Ticket> = {}): Ticket => ({ by: 'air', legs, euros: 100, name: null, link: null, ...more });
const train = (euros: number | null) => ticket([ride], { by: 'land', euros });

console.log('What is taken for one:');
const good = ticket([there, back], { name: 'TAP', link: 'https://example.org/a' });
eq(parseTicket({ ...good, more: 1 }), good, 'all of it, and nothing else');
eq(readTickets(storeTickets([good])), [good], 'stored and read again');
eq([storeTickets([]), readTickets(null), readTickets('{'), readTickets('[{}]')], [null, [], [], []] as any, 'nothing, and what can’t be read');
const wrong = (more: object, of: object = {}) => parseTicket({ ...ticket([{ ...there, ...of } as TicketLeg]), ...more });
eq([wrong({ by: 'sea' }), wrong({ euros: -1 }), wrong({ euros: 1.5 }), wrong({ legs: [] }), wrong({ legs: [there, back, ride] }), wrong({ link: 'http://example.org' }), wrong({ link: 'javascript:alert(1)' })], Array(7).fill(null), 'not without a way, a whole price and a safe link');
eq([wrong({}, { leaves: '24:00' }), wrong({}, { arrives: '' }), wrong({}, { day: there.day + 1 }), wrong({}, { end: 'home' }), wrong({}, { start: -1 }), wrong({}, { nights: 9 }), wrong({}, { lines: ['x'.repeat(61)] }), wrong({}, { from: 7 })], Array(8).fill(null), 'nor without times, a day and two ends');
const paidIn = (amount: number, currency: string) => ticket([there], { euros: null, price: { amount, currency } });
eq([parseTicket(paidIn(99.999, 'PLN')), parseTicket(paidIn(5, 'XAU')), parseTicket(paidIn(-5, 'PLN')), parseTicket({ ...paidIn(5, 'PLN'), price: null })], [paidIn(100, 'PLN'), null, null, null], 'a price in the currency it was paid in, to the cent');
eq([parseTickets(Array(MAX_TICKETS).fill(good))?.length, parseTickets(Array(MAX_TICKETS + 1).fill(good)), parseTickets({}), parseTickets([good, {}])], [MAX_TICKETS, null, null, null], 'a list, not too long');
eq(parseTickets(Array(MAX_TICKETS).fill({ ...good, legs: [there, back].map((l) => ({ ...l, lines: Array(10).fill('ü'.repeat(60)), from: 'ü'.repeat(100), to: 'ü'.repeat(100) })) , link: `https://example.org/${'x'.repeat(1900)}` })), null, 'nor larger than its column');

console.log('Which way it is for:');
const all = [good, train(39)];
const { of, loose } = chosenFor(plan, RULES, all);
eq([of(there)?.leg.lines, of(back)?.leg.lines, of(ride)?.ticket.euros, loose], [['TP 1274'], ['LH 1401', 'LH 1172'], 39, []] as any, 'there, back and between the cities');
eq(chosenFor({ ...plan, back: plan.back + DAY }, RULES, all).loose, [good], 'back on another day: a ticket for both ways is none any more, not even there');
eq(chosenFor({ ...plan, picks: plan.picks.slice(0, 1) }, RULES, [ticket([there]), train(39)]).loose, [train(39)], 'without the second city there is no ride');
eq(chosenFor({ ...plan, picks: [] }, RULES, all).loose, all, 'without concerts there is no way at all');
const later = ticket([there], { euros: 80 });
eq([withTicket(all, later), withTicket(all, train(20)), withTicket([later], good)], [[train(39), later], [good, train(20)], [good]], 'another one takes the place of those for the same ways');
eq(withTicket([train(39), later], ticket([back]), later), [train(39), ticket([back])], 'and of the one it was before a change');
eq(chosenFor(plan, RULES, [ticket([there]), later]).of(there)?.ticket, later, 'of two for one way the later counts');

console.log('What it costs:');
const costs = (tickets: Ticket[], more: object = {}) => { const c = costsOf(plan, { ...RULES, tickets, ...more }); return [c.ways, c.rides]; };
eq(costs([]), [140, 39], 'as estimated: €70 each way, €39 by train');
eq([costs([good]), costs([later]), costs([later, ticket([back], { euros: 55 })])], [[100, 39], [150, 39], [135, 39]], 'one price for both ways, for one of them, and for each');
eq([costs([train(20)]), costs([train(null)]), costs([ticket([there], { euros: null })])], [[140, 20], [140, 39], [140, 39]], 'the ride too; without a price the estimate stays');
const inZloty = [ticket([ride], { by: 'land', euros: null, price: { amount: 43, currency: 'PLN' } }), ticket([there, back], { euros: 90, price: { amount: 100.5, currency: 'EUR' } })];
eq([costs(inZloty, { rates: { PLN: 4.3 } }), costs(inZloty)], [[101, 10], [101, 39]], 'one in złoty is converted; without a rate the estimate stays; what they paid goes before what it was on sale for');
eq([costsOf(plan, { ...RULES, tickets: inZloty }).unrated, costsOf(plan, { ...RULES, tickets: inZloty, rates: { PLN: 4.3 } }).unrated, costsOf(plan, { ...RULES, tickets: inZloty, rates: { PLN: 4.3 } }).converted], [[{ amount: 43, currency: 'PLN' }], [], true], 'and that is said');
const abroad: Plan = { ...plan, picks: [{ ...plan.picks[0], ticket: { amount: 86, currency: 'PLN' } }, plan.picks[1]] };
eq([RULES, { ...RULES, rates: { PLN: 4.3 } }].map((r) => { const c = costsOf(abroad, r); return [c.tickets, c.unpriced.length]; }), [[30, 1], [50, 0]], 'concert tickets, too');
eq(costs([ticket([ride], { euros: 60 })]), [140, 60], 'a flight between two cities is no flight home');
eq(costsOf({ ...plan, back: plan.back + DAY }, { ...RULES, tickets: [good] }).ways, 140, 'one that is for no way any more costs nothing');
eq([waysBasis(plan, { ...RULES, tickets: [good] }), waysBasis(plan, { ...RULES, tickets: [later] })], ['The ways there and back cost what you chose.', 'The way there costs what you chose, the way back is estimated.'], 'it says so');
const byLand: Plan = { ...plan, picks: [{ ...plan.picks[0], way: { ...way, by: 'land', euros: 20, basis: 'guess' } }, plan.picks[1]] };
const look = { day: RULES.today, live: true, euros: 111, minutes: null, route: '', told: false };
const known = { ...RULES, fare: { key: fareKey(byLand), live: true, prices: [look] } as unknown as Fare, tickets: [ticket([there], { by: 'land', euros: 25 })] };
eq([costsOf(byLand, known).ways, waysBasis(byLand, known)], [136, `The way there costs what you chose, the flight back what was on sale for these days on ${dayText(RULES.today)}.`], 'a train there is chosen, and the price of the flight back is known');
eq([ridesBasis(plan, RULES), ridesBasis(plan, { ...RULES, tickets: [train(20)] })], ['Rides between cities are worked out from the distance.', 'Rides between cities cost what you chose.'], 'of the rides, too');
const both = { free: true, live: true };
eq([isWatched(plan, both, RULES.today), isWatched(plan, both, RULES.today, [train(20)]), isWatched(plan, both, RULES.today, [later]), isWatched({ ...plan, back: plan.back + DAY }, both, RULES.today, [good])], [true, true, false, true], 'nobody looks the flights up once one is chosen');
eq(waysOf(plan)!.there.euros, 70, 'the estimate itself is as it was');

console.log('What is said about it:');
eq([journeyText(there, 'air'), journeyText(back, 'air'), journeyText({ ...ride, nights: 1, changes: 2 }, 'land'), journeyText({ ...ride, minutes: null, changes: null }, 'land')], ['12:10 – 16:40 · 3.5 h, direct', '12:10 – 16:40 · 3.5 h, 1 stop', '18:10 – 22:10 the next day · 4.0 h, 2 changes', '18:10 – 22:10'], 'times, how long, how often one changes');
eq([linesOf(ride), linesOf({ ...ride, lines: [] }), linesOf({ ...ride, from: '', to: '' })], ['RJX 52: Wien Hbf → Praha hl.n.', 'Wien Hbf → Praha hl.n.', 'RJX 52'], 'as much as is known');
const late = { ...ride, like: ride.day - 70 * 86_400 };
const conn = { leaves: ride.leaves, arrives: ride.arrives, nights: 0, minutes: 240, door: 280, changes: 0, from: 'Wien Hbf', to: 'Praha hl.n.', lines: ['RJX 52'] };
eq([parseTicket(ticket([late], { by: 'land' }))?.legs[0].like, parseTicket(ticket([{ ...late, like: 5 }], { by: 'land' })), 'like' in parseTicket(ticket([ride]))!.legs[0]], [late.like, null, false], 'the day its times are of is kept');
eq([rideTicket(conn, ride, late.like).legs[0].like, 'like' in rideTicket(conn, ride).legs[0]], [late.like, false], 'when that isn’t its own');
const asOn = 'Its times are those of Thu 3 Dec: look again before you buy';
eq([likeText(late, { times: [conn], like: late.like }), likeText(late, { times: 'later', like: null }), likeText(late, { times: null, like: null }), likeText(late, { times: [], like: null })], [asOn, asOn, asOn, asOn], 'and said until the timetables are out');
eq([likeText(late, { times: [conn], like: null }), likeText(late, { times: [{ ...conn, leaves: '18:20' }], like: null }), likeText(late, { times: [{ ...conn, nights: 1 }], like: null }), likeText(late, undefined), likeText(ride, { times: 'later', like: null })], ['', 'We don’t find it in the timetables of this day: look again before you buy', 'We don’t find it in the timetables of this day: look again before you buy', '', ''], 'then it is there, or not');
eq([ticketName(good), ticketName(train(1)), ticketName({ ...train(1), legs: [{ ...ride, lines: [] }] }), ticketName(ticket([{ ...there, lines: [] }]))], ['Flight TP 1274 and LH 1401, LH 1172', 'RJX 52', 'Train or bus', 'Flight'], 'its name');
const at = (day: string, arrives: string, nights = 0) => lateFor({ day: d(day), arrives, nights, to: 'VIE' }, { day: d('2027-02-10') });
eq([at('2027-02-10', '18:00'), at('2027-02-10', '18:01'), at('2027-02-09', '23:50'), at('2027-02-09', '01:10', 1), at('2027-02-10', '00:40', 1)], ['', 'There at 18:01, too late for the concert', '', '', 'There at 00:40 the next day, too late for the concert'], 'too late for the concert');
const lands = (arrives: string, to: string, day = '2027-02-10') => lateFor({ day: d(day), arrives, nights: 0, to }, { day: d('2027-02-10'), way: { to: 'VIE', airportKm: 18, kmFrom: { VIE: 18, XXX: 110 } } });
eq([lands('17:00', 'VIE'), lands('18:00', 'VIE'), lands('17:00', 'XXX'), lands('17:01', 'XXX'), lands('18:30', 'XXX'), lands('23:00', 'XXX', '2027-02-09'), lands('17:01', 'Wien Hbf')], ['', '', '', 'Lands at 17:01, 110 km from the city: too late for the concert', 'There at 18:30, too late for the concert', '', ''], 'with the way from an airport far out');
eq(lateFor({ day: d('2027-02-10'), arrives: '17:50', nights: 0, to: 'YYY' }, { day: d('2027-02-10'), way: { to: 'YYY', airportKm: 100 } }), 'Lands at 17:50, 100 km from the city: too late for the concert', 'also the one the app would take');
eq([atWork({ ...ride, leaves: '12:00' }), atWork(ride), atWork({ ...ride, leaves: '06:00', arrives: '09:55' }), atWork(there)], [true, false, false, false], 'during working hours: not in the evening, early in the morning or on a Saturday');
eq([isFlight(good), isFlight(train(1)), isFlight(ticket([{ ...there, lines: [] }])), isFlight(ticket([{ ...there, from: 'Lisbon' }]))], [true, false, false, false], 'only airports and numbers can be asked for');

console.log('Links:');
const flights = [{ from: 'LIS', to: 'VIE', day: d('2027-02-06') }, { from: 'VIE', to: 'LIS', day: d('2027-02-14') }];
eq([flightLink(flights), flightLink([flights[0]]), flightLink([flights[0], { ...flights[1], from: 'PRG' }])], ['https://www.aviasales.com/search/LIS0602VIE14021', 'https://www.aviasales.com/search/LIS0602VIE1', 'https://www.aviasales.com/search/LIS0602VIE1'], 'flights');
eq(transitLink('Wien, Austria', 'Praha, Czech Republic', d('2027-02-11'), 'evening'), `https://www.google.com/maps/dir/Wien%2C%20Austria/Praha%2C%20Czech%20Republic/data=!4m6!4m5!2m3!6e0!7e2!8j${Date.UTC(2027, 1, 11, 17) / 1000}!3e3?hl=en`, 'trains and buses, from that evening on');

console.log('Out of Ignav’s answer:');
const segment = (number: string | null, from: string, leaves: string, to: string, arrives: string) =>
  ({ marketing_carrier_code: number && 'LH', flight_number: number, departure_airport: from, departure_time_local: leaves, arrival_airport: to, arrival_time_local: arrives });
const itinerary = { ignav_id: 'x1', price: { amount: 178.4, currency: 'EUR', status: 'confirmed' },
  outbound: { carrier: 'Lufthansa', duration_minutes: 400, segments: [segment('1173', 'LIS', '2027-02-06T19:30:00', 'FRA', '2027-02-06T23:20:00'), segment('1238', 'FRA', '2027-02-07T07:00:00', 'VIE', '2027-02-07T08:20:00')] },
  inbound: { carrier: 'Lufthansa', duration_minutes: 235, segments: [segment(null, 'VIE', '2027-02-14T10:00:00', 'LIS', '2027-02-14T12:55:00')] } };
eq(fromIgnavFlights(itinerary, 2), { id: 'x1', euros: 178, name: 'Lufthansa', legs: [
  { leaves: '19:30', arrives: '08:20', nights: 1, minutes: 400, changes: 1, from: 'LIS', to: 'VIE', lines: ['LH 1173', 'LH 1238'] },
  { leaves: '10:00', arrives: '12:55', nights: 0, minutes: 235, changes: 0, from: 'VIE', to: 'LIS', lines: [] },
] }, 'the whole way, by its first and its last flight');
eq([fromIgnavFlights(itinerary, 1), fromIgnavFlights({ ...itinerary, price: { amount: 9, currency: 'USD' } }, 2), fromIgnavFlights({ ...itinerary, inbound: { segments: [] } }, 2), fromIgnavFlights(null, 1)], [null, null, null, null], 'not half a ticket, one in dollars, or one without its flights');

console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
