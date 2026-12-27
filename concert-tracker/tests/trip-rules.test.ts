/**
 * How a trip around a concert is put together (#216). No database.
 *
 *   npx tsx tests/trip-rules.test.ts
 */
import { DAY_SECONDS as DAY, parseDayKey, concertDayKey } from '@/lib/concertDates';
import { daysNeeded, openPlan, readAddress, writeAddress } from '@/lib/trips/address';
import { costsOf, waysBasis } from '@/lib/trips/costs';
import { rideEuros, rideHours, type City } from '@/lib/trips/rides';
import {
  clash, dayCount, DEFAULT_LIMITS, firstVersion, fitsDays, missed, moveDays, otherConcerts, parseLimits, ridesOf, solve, swapIn, versionOf, versions, wayProblems, waysOf, weekday, worth,
  type TripConcert, type TripRules, type Way,
} from '@/lib/trips/rules';
import { citiesOf, tripName } from '@/lib/trips/view';
import { entries } from '@/lib/trips/visas';
import { goodWeeks } from '@/lib/trips/weeks';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

const place = (key: number, name: string, country: string, lat: number, lon: number): City => ({ key, name, country, countryName: '', lat, lon });
const WIEN = place(1, 'Wien', 'at', 48.2082, 16.3738);
const PRAHA = place(2, 'Praha', 'cz', 50.0755, 14.4378);
const BERLIN = place(3, 'Berlin', 'de', 52.52, 13.405);
const BRATISLAVA = place(4, 'Bratislava', 'sk', 48.1486, 17.1077);
const PARIS = place(5, 'Paris', 'fr', 48.8566, 2.3522);
const SOFIA = place(6, 'Sofia', 'bg', 42.6977, 23.3219);
const BUCHAREST = place(7, 'Bucureşti', 'ro', 44.4268, 26.1025);
const STOCKHOLM = place(8, 'Stockholm', 'se', 59.3293, 18.0686);
const TURKU = place(9, 'Turku', 'fi', 60.4518, 22.2666);

const d = (key: string) => parseDayKey(key)!;
const fly = (hours = 3.5, euros = 70, more: Partial<Way> = {}): Way => ({ by: 'air', hours, hoursOut: hours, euros, basis: 'fare', from: 'LIS', to: 'VIE', lands: null, airportKm: 18, fareDays: null, ahead: 0, ...more });
const RULES: TripRules = { ...DEFAULT_LIMITS, nearHours: 4, today: d('2027-01-04'), going: [], visas: null };

let n = 0;
/** A concert of an artist nobody else in the test is, unless told. */
function show(day: string, city: City, more: Partial<TripConcert> & { days?: number } = {}): TripConcert {
  n++;
  const { days = 1, ...rest } = more;
  return {
    id: n, who: `Band ${n}`, what: null, day: d(day), last: d(day) + (days - 1) * DAY, city, venue: 'Hall', status: 'NONE', delisted: false,
    acts: [{ id: 1000 + n, favorite: false, plays: 100 }], ticket: { amount: 30, currency: 'EUR' }, way: fly(), ...rest,
  };
}
const names = (list: TripConcert[] | undefined) => list?.map((c) => c.who);
const days = (p: { out: number; back: number } | null | undefined) => p && `${concertDayKey(p.out)} ${concertDayKey(p.back)}`;

console.log('\nrides');
eq(weekday(d('2027-02-06')), 6, '6 February 2027 is a Saturday');
eq(rideHours(WIEN, WIEN), 0, 'within a city: nothing');
eq([rideHours(WIEN, PRAHA), rideEuros(WIEN, PRAHA)], [3.8, 39], 'Wien to Praha: ~3.8 h, ~€39');
eq(rideHours(SOFIA, BUCHAREST) > 6, true, 'Sofia to Bucureşti is over 6 h: slow roads');
for (const [a, b] of [
  [place(20, 'Wellington', 'nz', -41.29, 174.78), place(21, 'Christchurch', 'nz', -43.53, 172.64)],
  [place(22, 'Fukuoka', 'jp', 33.59, 130.4), place(23, 'Busan', 'kr', 35.18, 129.08)],
  [place(30, 'Liverpool', 'gb', 53.41, -2.98), place(31, 'Douglas', 'im', 54.15, -4.48)],
  [place(24, 'Tanger', 'ma', 35.77, -5.8), place(25, 'Málaga', 'es', 36.72, -4.42)],
]) eq(rideHours(a, b), Infinity, `${a.name} to ${b.name}: a sea in between`);
eq(rideHours(place(26, 'Tokyo', 'jp', 35.68, 139.77), place(27, 'Osaka', 'jp', 34.69, 135.5)) < 7, true, 'Tokyo to Osaka: within one country');
eq(rideHours(place(28, 'Seattle', 'us', 47.61, -122.33), place(29, 'Vancouver', 'ca', 49.28, -123.12)) < 4, true, 'Seattle to Vancouver: neighbours');
eq(rideHours(place(32, 'Guatemala City', 'gt', 14.63, -90.51), place(33, 'San Salvador', 'sv', 13.69, -89.22)) < 4, true, 'Guatemala City to San Salvador: neighbours');
eq(rideHours(place(36, 'San José', 'cr', 9.93, -84.08), place(37, 'Managua', 'ni', 12.11, -86.24)) > 6, true, 'San José to Managua is over 6 h: slow roads');
eq(rideHours(place(34, 'Almaty', 'kz', 43.24, 76.89), place(35, 'Bishkek', 'kg', 42.87, 74.59)) < 5, true, 'Almaty to Bishkek: neighbours');
eq(rideHours(STOCKHOLM, TURKU), Infinity, 'Stockholm to Turku: a sea in between');
{
  const DUBLIN = place(10, 'Dublin', 'ie', 53.35, -6.26), BELFAST = place(11, 'Belfast', 'gb', 54.6, -5.93), GLASGOW = place(12, 'Glasgow', 'gb', 55.86, -4.25);
  const MANCHESTER = place(13, 'Manchester', 'gb', 53.48, -2.24), LONDON = place(14, 'London', 'gb', 51.507, -0.128), HELSINKI = place(15, 'Helsinki', 'fi', 60.17, 24.94);
  const TALLINN = place(16, 'Tallinn', 'ee', 59.437, 24.754), BARCELONA = place(17, 'Barcelona', 'es', 41.387, 2.17), PALMA = place(18, 'Palma', 'es', 39.57, 2.65);
  const ATHENS = place(19, 'Athens', 'gr', 37.98, 23.73), HERAKLION = place(20, 'Heraklion', 'gr', 35.34, 25.14), AARHUS = place(21, 'Aarhus', 'dk', 56.16, 10.2);
  const GOTEBORG = place(22, 'Göteborg', 'se', 57.71, 11.97), KOBENHAVN = place(23, 'København', 'dk', 55.68, 12.57), MALMO = place(24, 'Malmö', 'se', 55.605, 13.0);
  const ZAGREB = place(25, 'Zagreb', 'hr', 45.815, 15.98), TRIESTE = place(26, 'Trieste', 'it', 45.65, 13.77), BARI = place(27, 'Bari', 'it', 41.117, 16.87);
  const TIRANA = place(28, 'Tirana', 'al', 41.33, 19.82), CATANIA = place(29, 'Catania', 'it', 37.5, 15.09), HAMBURG = place(30, 'Hamburg', 'de', 53.551, 9.994);
  const YEREVAN = place(31, 'Yerevan', 'am', 40.18, 44.51), KARS = place(32, 'Kars', 'tr', 40.6, 43.1), TBILISI = place(33, 'Tbilisi', 'ge', 41.715, 44.83);
  eq(rideHours(DUBLIN, BELFAST) < 3, true, 'Dublin to Belfast is on land');
  for (const [a, b] of [[DUBLIN, MANCHESTER], [BELFAST, GLASGOW], [HELSINKI, TALLINN], [BARCELONA, PALMA], [ATHENS, HERAKLION], [YEREVAN, KARS]]) {
    eq([rideHours(a, b), rideHours(b, a)], [Infinity, Infinity], `${a.name} to ${b.name}: no train or bus`);
  }
  for (const [a, b, from, to] of [[ZAGREB, TRIESTE, 3, 5], [LONDON, PARIS, 4, 6], [KOBENHAVN, MALMO, 0.5, 1.5], [AARHUS, KOBENHAVN, 2, 4], [KOBENHAVN, HAMBURG, 4, 6], [AARHUS, GOTEBORG, 5.5, 8], [BARI, TIRANA, 15, 40], [CATANIA, BARI, 6, 10], [YEREVAN, TBILISI, 3, 6]] as const) {
    const hours = rideHours(a, b);
    eq([hours >= from && hours <= to, rideHours(b, a) === hours], [true, true], `${a.name} to ${b.name}: ~${hours} h`);
  }
}

console.log('\nwhat can follow what');
const sat = show('2027-02-06', WIEN);
eq(clash(sat, show('2027-02-06', PRAHA), RULES), 'the same evening', 'the same day');
eq(clash(show('2027-02-05', PRAHA, { days: 3 }), sat, RULES), 'the same evening', 'during a festival');
eq(clash(sat, show('2027-02-07', PRAHA), RULES), '', 'a Sunday has time for ~3.8 h');
eq(clash(show('2027-02-09', WIEN), show('2027-02-10', PRAHA), RULES), '~3.8 h from Wien to Praha on a work day', 'a Wednesday has not');
eq(clash(show('2027-02-09', WIEN), show('2027-02-11', PRAHA), RULES), '', 'unless the evening before is free');
eq(clash(show('2027-02-09', WIEN), show('2027-02-10', BRATISLAVA), RULES), '', 'an hour is no problem on a work day');
eq(clash(sat, show('2027-02-08', PARIS), RULES), '~14.7 h from Wien to Paris, over your 6 h', 'too far, however many days');
eq(clash(show('2027-02-06', STOCKHOLM), show('2027-02-10', TURKU), RULES), 'no train or bus between Stockholm and Turku', 'no way at all');

console.log('\nthe first and the last day');
const on = (out: string, back: string) => ({ out: d(out), back: d(back) });
eq(fitsDays(sat, on('2027-02-06', '2027-02-07')), true, 'a flight on Saturday morning is there for the evening');
eq(fitsDays({ ...sat, way: fly(6) }, on('2027-02-06', '2027-02-14')), false, 'not one of 6 h');
eq(fitsDays({ ...sat, way: fly(4.5, 70, { airportKm: 200 }) }, on('2027-02-06', '2027-02-14')), false, 'nor one to an airport 200 km away');
eq(fitsDays(show('2027-02-09', WIEN), on('2027-02-09', '2027-02-11')), false, 'nor one after work');
eq(fitsDays(show('2027-02-09', WIEN, { way: fly(1.5, 15, { by: 'land' }) }), on('2027-02-09', '2027-02-11')), true, 'but a train of 1.5 h is');
{
  // 26 h, and the evening there is ten hours earlier
  const far = (day: string, more = {}) => show(day, WIEN, { way: fly(26, 600, { airportKm: 0, ahead: 10 }), ...more });
  const there = (day: string, out: string) => fitsDays(far(day), on(out, '2027-02-28'));
  eq([there('2027-02-07', '2027-02-06'), there('2027-02-08', '2027-02-06')], [false, true], 'to the other side of the world on a Saturday: there on Monday evening, not on Sunday');
  eq([there('2027-02-12', '2027-02-11'), there('2027-02-13', '2027-02-11')], [false, true], 'after work on a Thursday: on Saturday');
  eq(fitsDays(show('2027-02-07', WIEN, { way: fly(26, 600, { ahead: -8 }) }), on('2027-02-06', '2027-02-28')), true, 'to the west the evening comes later');
  eq(fitsDays(show('2027-02-12', WIEN, { way: fly(30, 300, { hoursOut: 8, ahead: 4 }) }), on('2027-02-11', '2027-02-28')), true, 'a long way back is not late on the way there');
  const soon = far('2027-01-06');
  eq(versions([soon], RULES, [soon])[1].no, 'There is not enough time left before the concert', 'in two days on the other side of the world: too late, whatever the limits');
  const sunday = far('2027-02-07');
  eq(days(versions([sunday], RULES, [sunday])[1].plan), '2027-02-05 2027-02-13', 'so a week around a Sunday starts on Friday after work');
  const festival = far('2027-02-12', { days: 3 });
  eq(days(versions([festival], RULES, [festival])[1].plan), '2027-02-10 2027-02-17', 'and one with a festival from Friday on Wednesday: its first day is not missed');
}
eq(fitsDays(sat, on('2027-01-30', '2027-02-06')), false, 'one is back the day after the last concert at the earliest');

console.log('\nwhat a concert is worth');
const favorite = show('2027-02-06', WIEN, { acts: [{ id: 1, favorite: true, plays: 1000 }] });
eq(worth(favorite) > worth(sat), true, 'a favorite is worth more');
eq(worth({ ...sat, status: 'GOING' }) > worth({ ...sat, status: 'INTERESTED' }), true, 'going more than interested');
eq(worth(favorite, new Set([1])), 0, 'the same band again: nothing');
eq(worth({ ...favorite, status: 'INTERESTED' }, new Set([1])) > 0, true, 'unless the user marked it');
{
  const lineup = (n: number, favorite: boolean, plays: number) => Array.from({ length: n }, (_, i) => ({ id: 5000 + i, favorite, plays }));
  const club = show('2027-02-06', WIEN, { acts: lineup(1, false, 40) });
  const festival = show('2027-02-05', WIEN, { acts: lineup(15, true, 800), days: 3 });
  eq(worth(festival) > 3 * worth(club) && worth(festival) < 6 * worth(club), true, 'a festival of favorites more than three club shows, but not without end');
}

console.log('\nthe best concerts for given days');
{
  const must = show('2027-02-10', WIEN);
  const near = show('2027-02-12', PRAHA);
  const best = show('2027-02-13', BERLIN, { acts: [{ id: 2, favorite: true, plays: 900 }] });
  const rival = show('2027-02-13', PRAHA, { acts: [{ id: 3, favorite: false, plays: 5 }] });
  const far = show('2027-02-11', PARIS);
  const gone = show('2027-02-08', WIEN, { delisted: true });
  const all = [must, near, best, rival, far, gone];
  const week = on('2027-02-06', '2027-02-14');
  eq(names(solve(all, RULES, week, [must])?.picks), names([must, near, best]), 'a chain of rides, the favorite over its rival');
  eq(solve(all, RULES, week, [must, far]), null, 'musts that can’t follow each other: no trip');
  eq(solve(all, RULES, on('2027-01-04', '2027-02-14'), [must]), null, 'nobody leaves today');
  eq(names(solve([gone, must], RULES, week, [gone, must])?.picks), names([gone, must]), 'a vanished concert only as a must');
  eq(solve([], RULES, week, []), null, 'no concerts: no trip');

  // Going to a concert at home on a Tuesday
  const going = [{ id: 1, who: 'Home Band', city: 'Lisbon', day: d('2027-02-09'), last: d('2027-02-09'), atHome: true }];
  const early = show('2027-02-13', WIEN);
  eq(days(versions([early], RULES, [early])[1].plan), '2027-02-13 2027-02-21', 'without it: the week from that Saturday');
  eq(days(versions([early], { ...RULES, going: [{ ...going[0], day: d('2027-02-16'), last: d('2027-02-16') }] }, [early])[1].plan), '2027-02-06 2027-02-14', 'with one at home the Tuesday after: the week before');
  eq(missed({ ...week, picks: [must] }, going).length, 1, 'a trip over it says so');
  eq(missed({ ...on('2027-02-06', '2027-02-09'), picks: [] }, going).length, 0, 'back that day: in time for it');

  // A tour: the same band every night. One date is enough.
  const tour = ['2027-02-07', '2027-02-09', '2027-02-11', '2027-02-13'].map((day, i) => show(day, [WIEN, BRATISLAVA, PRAHA, BERLIN][i], { who: `Tour ${i}`, acts: [{ id: 7, favorite: true, plays: 5000 }] }));
  eq(names(solve(tour, RULES, week, [tour[1]])?.picks), ['Tour 1'], 'one date of a tour, the one that must be');
  const support = show('2027-02-12', PRAHA, { who: 'Other' });
  eq(names(solve([...tour, support], RULES, week)?.picks)?.length, 2, 'one date of a tour and another band');
}

console.log('\nshort, a week, two weeks');
{
  const must = show('2027-02-10', WIEN); // a Wednesday
  const [short, week, two] = versions([must], RULES, [must]);
  eq(days(short.plan), '2027-02-09 2027-02-11', 'short: Tuesday evening to Thursday');
  eq(days(week.plan), '2027-02-06 2027-02-14', 'a week: Saturday to Sunday');
  eq(days(two.plan), '2027-02-06 2027-02-21', 'two weeks: from the Saturday before, if an earlier one is no better');
  const first = (concerts: TripConcert[], c: TripConcert) => firstVersion((l) => versionOf(l, concerts, RULES, [c]))?.length;
  eq(first([must], must), 'short', 'the short one comes first when a week has no more concerts');
  eq(first([must, show('2027-02-12', PRAHA, { who: 'Other' })], must), 'week', 'a week that has more does');
  const distant = show('2027-02-10', WIEN, { way: fly(5.5, 180) });
  eq(first([distant], distant), 'week', 'and where a short one isn’t made');
  for (const [day, name, trip] of [['2027-02-12', 'Friday', '2027-02-11 2027-02-13'], ['2027-02-13', 'Saturday', '2027-02-12 2027-02-14'], ['2027-02-14', 'Sunday', '2027-02-13 2027-02-15']]) {
    const c = show(day, WIEN);
    eq(days(versions([c], RULES, [c])[0].plan), trip, `short, around a ${name}: there the evening before, back the day after`);
  }
  const far = show('2027-02-10', WIEN, { way: fly(5.5, 180) });
  eq(versions([far], RULES, [far])[0].no, 'The way there takes 5.5 h, over your 4 h for a short trip', 'no short trip for a long flight');
  // Nor one that ends in a city with a longer way home, however good the concert there
  const [near, slow] = [show('2027-02-09', BRATISLAVA), show('2027-02-10', WIEN, { way: fly(5.1), acts: [{ id: 1, favorite: true, plays: 5000 }] })];
  eq(names(versions([near, slow], RULES, [near])[0].plan?.picks), names([near]), 'nor for a long flight back');
  eq(names(versions([near, slow], { ...RULES, nearHours: 5.1 }, [near])[0].plan?.picks), names([near, slow]), 'unless the user calls that near');
  const end = show('2027-02-11', BRATISLAVA);
  eq(names(versions([near, slow, end], RULES, [near, end])[0].plan?.picks), names([near, slow, end]), 'between two concerts one goes there by train');
  const same = show('2027-02-10', BRATISLAVA, { way: fly(5.1) });
  eq(names(versions([near, same], RULES, [near])[0].plan?.picks), names([near, same]), 'another concert in the city of the must is as near as that one');
  eq(versions([must], { ...RULES, maxDays: 9 }, [must])[2].no, 'Longer than your 9 days', 'no two weeks over the limit');
  const festival = show('2027-02-12', WIEN, { days: 3 }); // Friday to Sunday
  const [f1, f2] = versions([festival], RULES, [festival]);
  eq(days(f1.plan), '2027-02-11 2027-02-15', 'a festival of three days: Thursday evening to Monday');
  eq(f2.plan !== null && f2.plan.back > festival.last && f2.plan.out < festival.day, true, 'a week around a festival that ends on a Sunday');
  const soon = show('2027-01-06', WIEN);
  eq(days(versions([soon], RULES, [soon])[1].plan)?.slice(0, 10), '2027-01-05', 'a concert in two days: leave tomorrow');
  const tomorrow = show('2027-01-05', WIEN);
  eq(versions([tomorrow], RULES, [tomorrow]).map((v) => v.no), Array(3).fill('There is not enough time left before the concert'), 'tomorrow is too late');
  const later = show('2027-02-19', PRAHA);
  const both = versions([must, later], RULES, [must, later]);
  eq([both[0].no, both[1].no], ['Your must-see concerts don’t fit into a few days', 'Your must-see concerts don’t fit into one week'], 'two musts nine days apart: no week');
  eq(both[2].plan?.picks.length, 2, 'but two weeks');
  const samePlace = show('2027-02-10', PRAHA);
  eq(versions([must, samePlace], RULES, [must, samePlace])[1].no, `${must.who} and ${samePlace.who} don’t go together: the same evening`, 'two musts on one evening: that is the reason');
  const paris = show('2027-02-12', PARIS);
  eq(versions([must, paris], RULES, [must, paris])[2].no, `${must.who} and ${paris.who} don’t go together: ~14.7 h from Wien to Paris, over your 6 h`, 'or the way between them');
  const between = show('2027-02-11', place(40, 'München', 'de', 48.1351, 11.582)), then = show('2027-02-13', place(41, 'Köln', 'de', 50.9375, 6.9603));
  const start = show('2027-02-09', WIEN);
  eq(rideHours(start.city, then.city) > 6, true, 'Wien to Köln is too far');
  eq(names(versions([start, between, then], { ...RULES, rideHours: 8 }, [start, then])[1].plan?.picks), names([start, between, then]), 'but not with München in between');
}

console.log('\nchanges by hand');
{
  const a = show('2027-02-09', WIEN);
  const b = show('2027-02-11', PRAHA);
  const same = show('2027-02-11', BRATISLAVA);
  const workday = show('2027-02-10', PRAHA);
  const free = show('2027-02-12', PRAHA);
  const plan = { ...on('2027-02-06', '2027-02-14'), picks: [a, b] };
  const swap = (c: TripConcert) => { const s = swapIn(c, plan.picks, RULES); return [names(s.gone), s.why]; };
  eq(swap(same), [[b.who], 'the same evening'], 'instead of the one of that evening');
  eq(swap(workday), [[a.who], '~3.8 h from Wien to Praha on a work day'], 'instead of the one before: the ride is on a work day');
  eq(swap(free), [[], ''], 'nothing has to go');
  eq(names(otherConcerts([a, b, same, workday, free, show('2027-02-12', PARIS)], plan, RULES).map((s) => s.concert))?.length, 3, 'only what can be reached');
  eq(names(moveDays(plan, on('2027-02-10', '2027-02-14')).picks), [b.who], 'later days: without the first concert');
  const tight = show('2027-02-06', WIEN, { way: fly(6.2) });
  const late = { ...on('2027-02-06', '2027-02-14'), picks: [tight, b] };
  eq(wayProblems(late).there !== '', true, 'its flight takes longer by now');
  eq(names(moveDays(late, on('2027-02-06', '2027-02-15')).picks), names([tight, b]), 'the other end moves: it stays, as it was made');
  eq(names(moveDays(late, on('2027-02-07', '2027-02-14')).picks), [b.who], 'leaving even later: it goes');
  eq(names(moveDays({ ...plan, back: d('2027-02-12') }, on('2027-02-05', '2027-02-12')).picks), names([a, b]), 'and so does one on the evening of the way back');
  const long = ridesOf([a, show('2027-02-13', PARIS)], RULES)[0];
  eq([long.problem !== '', long.when], [true, 'during the day'], 'a ride that is too long is named, not hidden');
  eq(ridesOf([a, b], RULES).map((r) => [concertDayKey(r.day), r.when]), [['2027-02-10', 'after work']], 'the evening before');
  eq(ridesOf([a, show('2027-02-10', BRATISLAVA)], RULES).map((r) => r.when), ['early, before work'], 'or early on the day itself');
}

console.log('\nwhat it costs');
{
  const a = show('2027-02-09', WIEN, { way: fly(3.5, 73) });
  const b = show('2027-02-11', PRAHA, { way: fly(3.6, 60.5, { to: 'PRG' }), ticket: null });
  const c = show('2027-02-12', PRAHA, { way: fly(3.6, 60.5, { to: 'PRG' }), ticket: { amount: 900, currency: 'CZK' } });
  const costs = costsOf({ ...on('2027-02-06', '2027-02-14'), picks: [a, b, c] }, RULES);
  eq([costs.ways, costs.rides, costs.nights, costs.housing, costs.tickets, costs.total], [134, 39, 8, 560, 30, 763], 'flights, rides, housing, tickets');
  eq(names(costs.unpriced), names([b, c]), 'no price and another currency are named');
  eq(costsOf({ ...on('2027-02-06', '2027-02-14'), picks: [] }, RULES).total, 560, 'no concerts: only the housing');
  const trip = on('2027-02-06', '2027-02-14');
  eq(waysBasis({ ...trip, picks: [a, b] }, RULES).startsWith('Each way counts as half'), true, 'two cities: halves');
  eq(waysBasis({ ...trip, picks: [{ ...a, way: { ...a.way, basis: 'guess' } }, { ...b, way: { ...b.way, basis: 'guess' } }] }, RULES).includes('guess'), true, 'a guess says so');
  // Two concerts in one city, seen at €120 and €340
  const cheap = show('2027-02-09', WIEN, { way: fly(3.5, 60, { fareDays: on('2027-02-08', '2027-02-10') }) });
  const near = show('2027-02-13', WIEN, { way: fly(3.5, 170, { fareDays: on('2027-02-07', '2027-02-14') }) });
  eq(waysOf({ ...trip, picks: [cheap, near] })?.there.euros, 170, 'one city: one fare for both ways, that of the nearest days');
  eq(costsOf({ ...trip, picks: [cheap, near] }, RULES).ways, 340, 'and its price is one somebody saw');
  eq(waysBasis({ ...trip, picks: [cheap, near] }, RULES), 'Flights cost what somebody saw lately for 7 – 14 Feb.', 'with its days');
}

console.log('\nthe address');
{
  const text = 'must=5,7&len=two&out=2027-02-06&back=2027-02-21&with=5,7,9';
  eq(writeAddress(readAddress(new URLSearchParams(text))), text, 'there and back');
  eq(writeAddress(readAddress(new URLSearchParams('must=5,x,-1,5&len=year&out=2027-02-30&back=2027-02-21&with=9'))), 'must=5', 'what is wrong is left out');
  eq(readAddress(new URLSearchParams('out=2027-02-06&back=2027-05-06')).days, null, 'no trip of three months');
  eq(['out=9999-12-01&back=9999-12-05', 'out=0001-01-01&back=0001-01-05'].map((q) => readAddress(new URLSearchParams(q)).days), [null, null], 'nor one in a year the database has no days for');
  const a = show('2027-02-09', WIEN);
  const b = show('2027-02-11', PRAHA);
  const at = (query: string) => openPlan(readAddress(new URLSearchParams(query)), [a, b], RULES);
  eq(names(at(`must=${a.id}`).plan?.picks), names([a, b]), 'without days: the best week');
  eq(at(`must=${a.id}&len=short`).length, 'short', 'or the version it names');
  const own = at(`must=${a.id}&len=week&out=2027-02-06&back=2027-02-14&with=${a.id},999`);
  eq([names(own.plan?.picks), own.length], [names([a]), 'week'], 'by hand: as it is, without concerts that are gone');
  eq(at(`must=${a.id}&out=2027-02-10&back=2027-02-14&with=${a.id},${b.id}`).must, [], 'a must that no longer fits is none');
  // The flight takes longer now, or the trip has begun: the plan stays
  const slow = { ...a, day: d('2027-02-06'), last: d('2027-02-06'), way: fly(6.2) };
  const kept = openPlan(readAddress(new URLSearchParams(`must=${slow.id}&out=2027-02-06&back=2027-02-14&with=${slow.id}`)), [slow], RULES);
  eq([names(kept.plan?.picks), names(kept.must)], [names([slow]), names([slow])], 'a flight that takes longer now: still in the plan');
  eq(wayProblems(kept.plan!), { there: 'Too late for the first concert', back: '' }, 'with the problem named');
  const under = openPlan(readAddress(new URLSearchParams(`must=${a.id}&out=2027-02-06&back=2027-02-14&with=${a.id}`)), [a, b], { ...RULES, today: d('2027-02-10') });
  eq([days(under.plan), names(under.plan?.picks)], ['2027-02-06 2027-02-14', names([a])], 'a trip that has begun: as it was');
  const later = openPlan(readAddress(new URLSearchParams(`must=${a.id}&out=2027-02-06&back=2027-02-14&with=${a.id},${b.id}`)), [a, { ...b, day: d('2027-03-11'), last: d('2027-03-11') }], RULES);
  eq([names(later.plan?.picks), names(later.moved)], [names([a]), names([b])], 'a concert that was put off: left out, and named');
  eq(days(at(`must=${a.id}&out=2026-12-05&back=2026-12-13&with=${a.id}`).plan), '2027-02-06 2027-02-14', 'days that are over: the best version');
  eq([at('must=999').plan, at('must=999').versions], [null, []], 'nothing known: no plan');
}

console.log('\nin words');
{
  // Vienna and Wien are one city, stored as two spellings
  const [a, b, c] = [show('2027-02-09', { ...WIEN, name: 'Vienna' }), show('2027-02-10', WIEN), show('2027-02-12', PRAHA)];
  const plan = (...picks: TripConcert[]) => ({ out: d('2027-02-06'), back: d('2027-02-14'), picks });
  eq([citiesOf([a, b]), citiesOf([a, b, c]), citiesOf([a, c, b])], [['Vienna'], ['Vienna', 'Praha'], ['Vienna', 'Praha', 'Wien']], 'the cities: each once in a row, also with two spellings');
  eq([tripName(plan(a, b)), tripName(plan(a, c, b)), tripName(plan())], ['Vienna in February', 'Vienna and Praha', 'Trip in February'], 'a name for the trip');
}

console.log('\ngood weeks');
{
  // Today is 4 January: from 5 March on. 13 March is a Saturday
  const all = (list: TripConcert[], rules = RULES, ...more: [{ out: number; back: number }[]?, Set<number>?]) => goodWeeks(list, rules, ...more).map((p) => `${days(p)} ${names(p.picks)}`);
  const a = show('2027-03-16', WIEN), b = show('2027-03-18', PRAHA), c = show('2027-03-20', BERLIN);
  const week = `2027-03-13 2027-03-21 ${names([a, b, c])}`;
  eq(all([a, b, c]), [week], 'three concerts in a row: one week, from weekend to weekend');
  eq(all([]), [], 'nothing without concerts');
  eq(all([show('2027-02-16', WIEN), show('2027-02-18', PRAHA)]), [], 'nor for the next two months');
  eq(all([show('2027-03-07', WIEN), show('2027-03-08', WIEN)]).map((w) => w.slice(0, 10)), ['2027-03-06'], 'the first Saturday after them');
  eq(all([show('2027-03-05', WIEN, { status: 'GOING' })]), [], 'for a concert on the first day one would have to leave before');

  const [sat, sun] = [show('2027-03-20', WIEN), show('2027-03-21', WIEN)];
  eq(all([sat, sun]), [`2027-03-20 2027-03-22 ${names([sat, sun])}`], 'two evenings near enough: a long weekend');
  const [farSat, farSun] = [sat, sun].map((o) => ({ ...o, way: fly(5) }));
  eq(all([farSat, farSun]), [`2027-03-19 2027-03-27 ${names([farSat, farSun])}`], 'a longer flight: a week, from Friday after work to be there on Saturday');
  eq(all([farSat, farSun], { ...RULES, nearHours: 5 }).map((w) => w.slice(0, 21)), ['2027-03-19 2027-03-22'], 'unless the user calls that near');

  const acts = (favorite: boolean, ...ids: number[]) => ({ acts: ids.map((id) => ({ id, favorite, plays: 100 })) });
  const one = (more: Partial<TripConcert>) => all([show('2027-03-20', WIEN, more)]).length;
  eq([one({}), one({ status: 'INTERESTED' }), one({ status: 'GOING' }), one(acts(true, 1)), one(acts(false, 1, 2)), one(acts(false))], [0, 1, 1, 1, 1, 0], 'one concert is enough with a mark, a favorite or two artists');
  eq(all([show('2027-03-16', WIEN, acts(false, 1)), show('2027-03-18', PRAHA, acts(false, 1))]), [], 'one artist in two cities is one');
  eq(all([a, { ...b, delisted: true }]), [], 'one that vanished doesn’t count');

  const festival = show('2027-03-19', WIEN, { days: 3, ...acts(false, 1, 2) }); // Friday to Sunday
  eq(all([festival]), [`2027-03-18 2027-03-22 ${names([festival])}`], 'a festival until Sunday: from the evening before to the day after');
  const away = { ...festival, way: fly(7) };
  eq(all([away]).length === 1 && goodWeeks([away], RULES).every((p) => p.back > away.last && p.out < away.day && dayCount(p) >= 8 && dayCount(p) <= 10), true, 'far away: about a week around it');

  const [e, f] = [show('2027-03-23', WIEN), show('2027-03-25', PRAHA)];
  eq(all([a, b, c, e, f]), [week], 'two weeks that share a weekend: the better one');
  const [g, h] = [show('2027-03-30', WIEN), show('2027-04-01', PRAHA)];
  const next = `2027-03-27 2027-04-04 ${names([g, h])}`;
  eq(all([a, b, c, g, h]), [week, next], 'the best first');
  eq(all([a, b, c, g, h], RULES, [on('2027-03-16', '2027-03-20')]), [next], 'none on a day of a saved trip');
  const ids = (list: TripConcert[]) => new Set(list.map((o) => o.id));
  eq(all([a, b, c, g, h], RULES, [], ids([a, b, c])), [next], 'nor one that was turned down');
  // Far from them, and dearer: not the best for these days, but the best with something new
  const [sofia, plovdiv] = [show('2027-03-16', SOFIA, { way: fly(6, 300) }), show('2027-03-18', SOFIA, { way: fly(6, 300) })];
  eq(all([a, b, c, sofia, plovdiv]).map((w) => w.slice(22)), [String(names([a, b, c]))], 'the best concerts of a week');
  eq(all([a, b, c, sofia, plovdiv], RULES, [], ids([a, b, c])).map((w) => w.slice(22)), [String(names([sofia, plovdiv]))], 'turned down: new ones elsewhere have their turn');
  const alone = show('2027-03-17', PARIS);
  eq(all([a, b, c, sofia, plovdiv, alone], RULES, [], ids([a, b, c])).map((w) => w.slice(22)), [String(names([sofia, plovdiv]))], 'one alone, cheaper but not worth a trip, doesn’t hide them');
  eq(all([sofia, plovdiv, alone]).map((w) => w.slice(22)), [String(names([sofia, plovdiv]))], 'nor when nothing was turned down');
  const filler = show('2027-03-23', PRAHA, { acts: [{ id: 9_999, favorite: false, plays: 1 }] });
  eq([all([sat, sun, filler]).map((w) => w.slice(22)), all([sat, sun, filler], RULES, [], ids([sat, sun]))], [[String(names([sat, sun]))], []], 'a weekend turned down isn’t back as a week with one more that isn’t worth its ride');
  const instead = show('2027-03-18', PRAHA, { acts: [{ id: 9_998, favorite: false, plays: 50 }] });
  eq(all([a, b, instead], RULES, [], ids([a, b])).map((w) => w.slice(22)), [String(names([a, instead]))], 'a new one on the evening of a better one that was turned down: it comes with the others');
  const friday = show('2027-03-19', WIEN, acts(true, 1));
  eq(all([friday]), [`2027-03-18 2027-03-21 ${names([friday])}`], 'the last concert is on a Friday: a long weekend, no week');
  const fresh = show('2027-03-14', WIEN);
  eq(all([a, b, c, fresh], RULES, [], ids([a, b, c])), [`2027-03-13 2027-03-21 ${names([fresh, a, b, c])}`], 'until a new concert joins it');
  eq(all([a, b, c, e, f], RULES, [], ids([a, b, c])).map((w) => w.slice(0, 21)), ['2027-03-20 2027-03-28'], 'the week after it has its chance then');
  const going = (city: string, atHome = false) => [{ id: 999_999, who: 'Someone', city, day: d('2027-03-17'), last: d('2027-03-17'), atHome }];
  eq(all([a, b, c], { ...RULES, going: going('Paris') }), [], 'no trip over a concert they are going to');
  const [fa, fb, fc] = [a, b, c].map((o, i) => ({ ...o, ...acts(true, 9_000 + i, 9_100 + i), way: fly(4.5) }));
  const paris = show('2027-03-17', PARIS, { status: 'GOING' });
  eq(all([fa, fb, fc, paris], { ...RULES, going: [{ ...going('Paris')[0], id: paris.id }] }).map((w) => w.slice(22)), [String(names([paris]))], 'but one to that concert, also when others would be better');
}

eq(days(daysNeeded([{ day: d('2027-02-09'), last: d('2027-02-10') }], { days: null, picks: [] }, RULES.today)), '2027-01-17 2027-03-05', 'concerts of 16 days before and after, and a week more');
eq(days(daysNeeded([{ day: d('2027-01-09'), last: d('2027-01-09') }], { days: on('2027-01-07', '2027-02-10'), picks: [] }, RULES.today)), '2027-01-04 2027-02-10', 'from today on, and to the end of the trip');
eq(days(daysNeeded([], { days: on('2027-02-06', '2027-02-14'), picks: [1] }, RULES.today)), '2027-01-30 2027-02-21', 'a week around a plan without a must');

console.log('\nlimits');
eq(parseLimits({ rideHours: 4, maxDays: 9, nightEuros: 55 }), { rideHours: 4, maxDays: 9, nightEuros: 55 }, 'as offered');
for (const wrong of [null, {}, { ...DEFAULT_LIMITS, rideHours: 7 }, { ...DEFAULT_LIMITS, maxDays: 10 }, { ...DEFAULT_LIMITS, nightEuros: -1 }, { ...DEFAULT_LIMITS, nightEuros: 9999 }, { ...DEFAULT_LIMITS, nightEuros: '70' }]) {
  eq(parseLimits(wrong), null, `not ${JSON.stringify(wrong)}`);
}

/** Milliseconds of work, the best of three: the clock would also count the time other programs had the processor. */
const work = (run: () => void) => Math.min(...[1, 2, 3].map(() => {
  const from = process.cpuUsage();
  run();
  return process.cpuUsage(from).user / 1000;
}));

{
  // A favorite city in summer: every evening several concerts, two weeks.
  const many = Array.from({ length: 160 }, (_, i) => show(concertDayKey(d('2027-06-01') + (i % 32) * DAY), [WIEN, PRAHA, BERLIN, BRATISLAVA][i % 4], { acts: [{ id: i % 60, favorite: i % 9 === 0, plays: i * 7 }] }));
  const ms = work(() => versions(many, RULES, [many[80]]));
  const two = work(() => versions(many, RULES, [many[40], many[81]]));
  eq(ms < 1500 && two < 1500, true, `160 concerts: fast enough for a phone (${Math.round(ms)} ms, two musts ${Math.round(two)} ms)`);
}

{
  // A year with three concerts a day
  const year = Array.from({ length: 1000 }, (_, i) => show(concertDayKey(d('2027-03-01') + (i % 340) * DAY), [WIEN, PRAHA, BERLIN, BRATISLAVA, PARIS, SOFIA][i % 6], { days: i % 14 === 0 ? 3 : 1, acts: [{ id: i % 300, favorite: i % 9 === 0, plays: i }] }));
  let found: ReturnType<typeof goodWeeks> = [];
  const ms = work(() => { found = goodWeeks(year, RULES); });
  eq(found.length > 20 && ms < 1000, true, `1,000 concerts: ${found.length} good weeks in ${Math.round(ms)} ms`);
  // Half of the countries take a visa for which it is always too late
  const entry = entries('xx', Object.fromEntries(['at', 'de', 'fr'].map((c) => [c, { word: 'free', days: null }])), { at: { say: 'visa', until: null, weeks: 52 }, de: { say: 'visa', until: null, weeks: 52 } }, null);
  const visas = Object.fromEntries(['at', 'cz', 'de', 'sk', 'fr', 'bg'].map((c) => [c, entry(c, c)]));
  const slow = work(() => { found = goodWeeks(year, { ...RULES, visas }); });
  eq(found.length > 20 && slow < 2000, true, `with those one may not get to: ${found.length} in ${Math.round(slow)} ms`);
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
