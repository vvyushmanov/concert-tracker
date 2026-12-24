/**
 * Hundreds of made-up lists of concerts: whatever they are, a plan, a change by hand and a good week keep to the
 * rules of docs/TRIPS.md. The same ones each time; SEED=7 N=2000 looks at others, and more of them. No database.
 *
 *   npx tsx tests/trip-random.test.ts
 */
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey } from '@/lib/concertDates';
import { openPlan, readAddress, writeAddress } from '@/lib/trips/address';
import { costsOf } from '@/lib/trips/costs';
import type { City } from '@/lib/trips/rides';
import {
  clash, dayCount, DEFAULT_LIMITS, fitsDays, forShort, missed, moveDays, otherConcerts, ridesOf, solve, swapIn, versions, visasFor, wayProblems, worth,
  type Plan, type TripConcert, type TripDays, type TripRules,
} from '@/lib/trips/rules';
import { atLeast, EASY, entries, SURE, WORDS, type Entry, type Own, type State } from '@/lib/trips/visas';
import { AHEAD_DAYS, goodWeeks, turnedDownWith } from '@/lib/trips/weeks';

/** Mulberry32. */
let seed = Number(process.env.SEED ?? 1);
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const upTo = (n: number) => Math.floor(random() * n);
const pick = <T>(list: readonly T[]): T => list[upTo(list.length)];

/** Each with the hours from Lisbon. */
const CITIES = ([
  ['Wien', 'at', 48.2, 16.37, 3.8], ['Bratislava', 'sk', 48.14, 17.1, 4], ['Praha', 'cz', 50.07, 14.43, 3.9], ['Berlin', 'de', 52.52, 13.4, 4.2],
  ['Paris', 'fr', 48.85, 2.35, 2.5], ['Stockholm', 'se', 59.33, 18.07, 5.5], ['Madrid', 'es', 40.4, -3.7, 1.3], ['Tokyo', 'jp', 35.68, 139.77, 17],
] as const).map(([name, country, lat, lon, hours], key) => ({ city: { key, name, country, countryName: '', lat, lon } as City, hours }));
const START = parseDayKey('2027-01-04')!;

function world(): { concerts: TripConcert[]; rules: TripRules } {
  const concerts = Array.from({ length: pick([5, 15, 40, 80]) }, (_, i): TripConcert => {
    const { city, hours } = pick(CITIES);
    const day = START + (1 + upTo(100)) * DAY;
    const way = Math.round((hours + random() * 1.5) * 10) / 10;
    return {
      id: i + 1, who: `Band ${i + 1}`, what: null, day, last: day + (random() < 0.15 ? upTo(5) : 0) * DAY, city, venue: 'Hall',
      status: pick(['NONE', 'NONE', 'NONE', 'INTERESTED', 'GOING']), delisted: random() < 0.05,
      acts: Array.from(new Set([upTo(25), upTo(25), upTo(25)].slice(upTo(3))), (id) => ({ id, favorite: id % 7 === 0, plays: id * 37 })),
      ticket: random() < 0.3 ? null : { amount: upTo(8000) / 100, currency: pick(['EUR', 'EUR', 'CZK']) },
      way: {
        by: city.name === 'Madrid' && random() < 0.5 ? 'land' : 'air', hours: way, hoursOut: way - random(), euros: upTo(300) / 2, basis: 'fare', from: 'LIS', to: 'XXX', lands: null, airportKm: upTo(80),
        fareDays: { out: day - DAY, back: day + DAY }, ahead: city.name === 'Tokyo' ? 9 : 1,
      },
    };
  });
  const going = concerts.filter((c) => c.status === 'GOING' && !c.delisted).map((c) => ({ id: c.id, who: c.who, city: c.city.name, day: c.day, last: c.last, atHome: false }));
  return { concerts, rules: { ...DEFAULT_LIMITS, rideHours: pick([2, 4, 6, 10]), maxDays: pick([9, 16]), nightEuros: pick([0, 70, 300]), nearHours: pick([3, 4, 5]), today: START + upTo(10) * DAY, going, visas: random() < 0.3 ? null : borders() } };
}

/** Any rules, and anything the user may say of them. */
function borders(): Record<string, Entry> {
  const own = (): Own => {
    const say = pick(['rules', 'have', 'applied', 'free', 'visa', 'no'] as const);
    return { say, until: say === 'have' ? START + upTo(120) * DAY : null, weeks: pick([null, 12, 30, 40]) };
  };
  const codes = CITIES.map(({ city }) => city.country);
  const rules = Object.fromEntries(codes.map((code) => [code, { word: random() < 0.6 ? pick(['visa', 'unknown'] as const) : pick(WORDS), days: null }]));
  const said = Object.fromEntries([...codes, 'schengen'].filter(() => random() < 0.4).map((area) => [area, own()]));
  const entry = entries('xx', rules, said, null);
  return Object.fromEntries(codes.map((code) => [code, entry(code, code)]));
}
/** The worst it takes at a border. */
const worst = (p: Plan, rules: TripRules): State => visasFor(p, rules)[0]?.state ?? 'free';

const text = (p: Plan) => `${concertDayKey(p.out)} – ${concertDayKey(p.back)}: ${p.picks.map((c) => `${c.id} ${c.city.name} ${concertDayKey(c.day).slice(5)}${c.last > c.day ? ` to ${concertDayKey(c.last).slice(5)}` : ''} (${c.way.hours} h)`).join(', ')}`;
/** What was broken: how often, and the first case. */
const broken = new Map<string, { times: number; first: string }>();
const must = (holds: boolean, what: string, plan: Plan) => {
  if (!holds) broken.set(what, { times: (broken.get(what)?.times ?? 0) + 1, first: broken.get(what)?.first ?? text(plan) });
};
const inARow = (picks: TripConcert[], ok: (a: TripConcert, b: TripConcert) => boolean) => picks.slice(1).every((b, i) => ok(picks[i], b));

/** Also after changes by hand. */
function checkAny(name: string, p: Plan, { concerts, rules }: ReturnType<typeof world>) {
  must(p.picks.every((c) => fitsDays(c, p)), `${name}: one is there for every concert`, p);
  must(inARow(p.picks, (a, b) => b.day > a.last), `${name}: one concert an evening`, p);
  must(ridesOf(p.picks, rules).every((r) => r.day >= p.out && r.day <= p.back), `${name}: the rides are on its days`, p);
  const c = costsOf(p, rules);
  const tickets = p.picks.reduce((sum, { ticket }) => sum + (ticket?.currency === 'EUR' ? ticket.amount : 0), 0);
  must(c.total === c.ways + c.rides + c.housing + c.tickets && c.housing === (dayCount(p) - 1) * rules.nightEuros && Math.abs(c.tickets - tickets) <= 0.5, `${name}: the costs add up`, p);
  const query = writeAddress({ must: [], length: null, days: { out: p.out, back: p.back }, picks: p.picks.map((o) => o.id) });
  const again = openPlan(readAddress(new URLSearchParams(query)), concerts, rules, () => [], true);
  must(text(again.plan!) === text(p) && again.moved.length === 0, `${name}: its address opens the same plan`, p);
}
/** What the app has made. */
function checkMade(name: string, p: Plan, w: ReturnType<typeof world>, musts: TripConcert[] = []) {
  const { rules } = w;
  checkAny(name, p, w);
  must(p.out > rules.today && p.back > p.out && dayCount(p) <= rules.maxDays, `${name}: days to come, within the limit`, p);
  must(musts.every((c) => p.picks.includes(c)), `${name}: every must is in`, p);
  must(inARow(p.picks, (a, b) => !clash(a, b, rules)), `${name}: one gets from each concert to the next`, p);
  must(wayProblems(p).there + wayProblems(p).back === '', `${name}: nothing is wrong with the ways`, p);
  const near = (c: TripConcert) => forShort(c.way, rules) || musts.some((m) => m.city.key === c.city.key);
  const asked = new Set(musts.map((m) => rules.visas?.[m.city.country].area));
  must(musts.length === 0 || visasFor(p, rules).every((v) => asked.has(v.entry.area) || atLeast(v.state, SURE)), `${name}: it adds no country one doesn't get into`, p);
  must(dayCount(p) >= 7 || (near(p.picks[0]) && near(p.picks[p.picks.length - 1])), `${name}: a few days only for a short way there and back`, p);
}

function changeByHand(plan: Plan, w: ReturnType<typeof world>) {
  for (let i = 0; i < 6; i++) {
    const days = pick([{ ...plan, out: plan.out - DAY }, { ...plan, out: plan.out + DAY }, { ...plan, back: plan.back - DAY }, { ...plan, back: plan.back + DAY }]);
    const others = otherConcerts(w.concerts, plan, w.rules);
    if (random() < 0.5) {
      if (days.out > w.rules.today && days.back > days.out) plan = moveDays(plan, days);
    } else if (others.length > 0) {
      const { concert, picks, gone } = pick(others);
      must(picks.includes(concert) && picks.length + gone.length === plan.picks.length + 1, 'by hand: a swap loses nothing unsaid', plan);
      plan = { ...plan, picks: swapIn(concert, plan.picks, w.rules).picks };
    }
    checkAny('by hand', plan, w);
  }
}

/** The score of the best plan, by trying all of them; null when these are too many. */
function bestOfAll(concerts: TripConcert[], rules: TripRules, days: TripDays, musts: TripConcert[]): number | null {
  const asked = new Set(musts.map((m) => rules.visas?.[m.city.country].area));
  const list = concerts.filter((c) => fitsDays(c, days) && (!c.delisted || musts.includes(c)) && (asked.has(rules.visas?.[c.city.country].area) || visasFor({ ...days, picks: [c] }, rules).every((v) => atLeast(v.state, SURE)))).sort((a, b) => a.day - b.day || a.last - b.last || a.id - b.id);
  if (list.length > 10) return null;
  let best: number | null = null;
  for (let set = 1; set < 1 << list.length; set++) {
    const picks = list.filter((_, i) => set & (1 << i));
    if (!musts.every((c) => picks.includes(c)) || !inARow(picks, (a, b) => !clash(a, b, rules))) continue;
    // One of bands seen on the days before is in only as a must
    if (picks.some((c, i) => i > 0 && !musts.includes(c) && worth(c, new Set(picks.slice(0, i).flatMap((o) => o.acts.map((a) => a.id)))) <= 0)) continue;
    const plan = solve(picks, rules, days, picks);
    if (plan && (best === null || plan.score > best)) best = plan.score;
  }
  return best;
}

const [LISTS, count] = [Number(process.env.N ?? 300), { plans: 0, weeks: 0, doubtful: 0, compared: 0 }];
for (let n = 0; n < LISTS; n++) {
  const w = world();
  const { concerts, rules } = w;
  for (let k = 0; k < 4; k++) {
    const one = pick(concerts);
    const musts = [one, ...concerts.filter((c) => c !== one && Math.abs(c.day - one.day) < 6 * DAY).slice(0, Math.max(0, k - 1))];
    for (const { length, plan } of versions(concerts, rules, musts)) {
      if (!plan) continue;
      count.plans++;
      checkMade(length, plan, w, musts);
      changeByHand(plan, w);
    }
    // What a plan costs the user in concerts they are going to is counted after the choice, so without those
    const [free, out] = [{ ...rules, going: [] }, rules.today + (1 + upTo(80)) * DAY];
    const days = { out, back: out + pick([2, 3, 8, 15]) * DAY };
    const [found, best] = [solve(concerts, free, days, k > 0 ? [] : [one]), bestOfAll(concerts, free, days, k > 0 ? [] : [one])];
    if (found && best !== null) {
      count.compared++;
      must(Math.abs(found.score - best) < 1e-6, 'for given days: the best there is', found);
    }
  }
  if (n % 4 > 0) continue;
  const taken = pick([[], [{ out: START + 70 * DAY, back: START + 78 * DAY }]]);
  const all = goodWeeks(concerts, rules, taken);
  const sure = (p: Plan) => atLeast(worst(p, rules), SURE);
  const weeks = all.filter(sure);
  if (all.length > 0) must(all.slice(0, weeks.length).every(sure), 'good weeks: those one may not get to come last', all[0]);
  all.slice(weeks.length).forEach((p) => {
    count.doubtful++;
    must(['late', 'unknown'].includes(worst(p, rules)), 'good weeks: none where the user won’t go, or that is closed to them', p);
  });
  goodWeeks(concerts, rules, taken, new Set(), true).forEach((p) => must(atLeast(worst(p, rules), EASY), 'good weeks without a new visa: none takes one', p));
  for (const [easy, shown] of [[false, all], [true, goodWeeks(concerts, rules, taken, new Set(), true)]] as const) {
    if (shown.length === 0) continue;
    const down = pick(shown);
    const known = new Set(turnedDownWith(down, shown, concerts, rules, easy).map((c) => c.id));
    const key = (p: Plan) => p.picks.map((c) => c.id).join();
    const after = goodWeeks(concerts, rules, taken, known, easy);
    must(!after.some((p) => key(p) === key(down)), 'a week that was turned down stays away', down);
    must(after.every((p) => p.out !== down.out || p.back !== down.back || shown.some((o) => key(o) === key(p))), 'and no other comes on the same days', down);
    // By themselves: those on the days that are free now may be better. And on other days, if a visa is in time for those
    for (const other of shown) {
      const comes = (known: Set<number>) => goodWeeks(other.picks, rules, [], known, easy).length > 0;
      if (other !== down && comes(new Set())) must(comes(known), 'and takes no other one along', other);
    }
  }
  for (const [i, p] of all.entries()) {
    if (i >= weeks.length) must(p.picks.some((c) => !weeks.some((o) => o.picks.includes(c))), 'good weeks: one the user may not get to has a concert that is in no other', p);
  }
  weeks.forEach((p, i) => {
    count.weeks++;
    checkMade('good weeks', p, w);
    must(p.out >= rules.today + AHEAD_DAYS * DAY && !p.picks.some((c) => c.delisted), 'good weeks: far enough ahead, of concerts that are listed', p);
    must(missed(p, rules.going).length === 0, 'good weeks: none takes the user away from a concert', p);
    must([...taken, ...weeks.slice(0, i)].every((o) => p.back < o.out || o.back < p.out), 'good weeks: none overlaps another one or a saved trip', p);
  });
}

console.log(`${count.plans} plans, ${count.weeks} good weeks and ${count.doubtful} one may not get to, ${count.compared} compared with every other choice`);
broken.forEach(({ times, first }, what) => console.error(`  ❌ ${what}: broken ${times} times, first in ${first}`));
const enough = LISTS < 300 || (count.plans > 500 && count.weeks > 50 && count.doubtful > 10 && count.compared > 200);
if (!enough) console.error('  ❌ too few of them to say anything');
console.log(broken.size > 0 || !enough ? '\nfailed' : '\nall passed');
process.exit(broken.size > 0 || !enough ? 1 : 0);
