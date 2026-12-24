/**
 * Weeks and long weekends worth a trip, found among all of the user's concerts (#218), with the
 * calculation of a trip around one concert (rules.ts). docs/TRIPS.md has the rules in words. Pure functions.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { isSaved } from '@/lib/concertStatus';
import { fitsDays, forShort, missed, solve, versionOf, visasFor, weekday, workdays, type ScoredPlan, type TripConcert, type TripDays, type TripRules } from './rules';
import { atLeast, EASY, SURE, visasOf, type Visa } from './visas';

/** The app suggests nothing sooner: flights are dear by then, and a visa takes its time. */
export const AHEAD_DAYS = 60;

/** From weekend to weekend, in days from its Saturday; or from Friday after work, for a way too long to be there on Saturday evening. */
const WEEKS: [first: number, last: number][] = [[0, 8], [-1, 7]];
/** A long weekend: three days, or four. */
const WEEKENDS: [first: number, last: number][] = [[-2, 1], [-1, 1], [-1, 2], [0, 2], [0, 3]];

const from = (saturday: number, [first, last]: [number, number]): TripDays => ({ out: saturday + first * DAY, back: saturday + last * DAY });
const saturdayBefore = (day: number): number => day - ((weekday(day) + 1) % 7) * DAY;
const overlap = (a: TripDays, b: TripDays): boolean => a.out <= b.back && b.out <= a.back;

/** Two of the user's artists, or one that means something to them. */
const isWorth = ({ picks }: ScoredPlan): boolean =>
  picks.some((c) => isSaved(c.status) || c.acts.some((a) => a.favorite)) || new Set(picks.flatMap((c) => c.acts.map((a) => a.id))).size > 1;

/**
 * The good ones, the best for its money first. None overlaps another one, nor any of `taken`, and each has a
 * concert that isn't among the `known` ones: those of weeks the user has turned down.
 *
 * Last come those for which it is too late to apply for a visa, or nobody knows whether it takes one. They may
 * overlap the others: the user learns what they miss, and may know better. Not with `easy`: only where it takes no new visa.
 */
export function goodWeeks(concerts: TripConcert[], rules: TripRules, taken: TripDays[] = [], known: ReadonlySet<number> = new Set(), easy = false): ScoredPlan[] {
  const sure = weeksWith(concerts, { ...rules, least: easy ? EASY : SURE }, taken, known);
  const countries = concerts.flatMap((c) => [c.city.country, c.way.lands ?? []].flat());
  const earliest = rules.today + AHEAD_DAYS * DAY;
  // The least time to apply, and no visa that lasts: when nothing is in doubt then, it never is
  const doubt = !easy && visasOf(rules.visas, countries, { out: earliest, back: Infinity }, rules.today).some(isDoubtful);
  if (!doubt) return sure;
  return [...sure, ...weeksWith(concerts, { ...rules, least: 'late' }, taken, known).filter((p) => visasFor(p, rules).some(isDoubtful))];
}
const isDoubtful = ({ state }: Visa): boolean => atLeast(state, 'late') && !atLeast(state, SURE);

function weeksWith(concerts: TripConcert[], rules: TripRules, taken: TripDays[], known: ReadonlySet<number>): ScoredPlan[] {
  const earliest = rules.today + AHEAD_DAYS * DAY;
  const list = concerts.filter((c) => !c.delisted && c.day >= earliest);
  const near = list.filter((c) => forShort(c.way, rules));
  const isGood = (p: ScoredPlan) =>
    isWorth(p) && missed(p, rules.going).length === 0 && !p.picks.every((c) => known.has(c.id)) && visasFor(p, rules).every((v) => atLeast(v.state, rules.least ?? SURE));
  /** Is this plan better with the concert than without it? */
  const pays = (c: TripConcert, plan: ScoredPlan): boolean => {
    const rest = plan.picks.filter((o) => o !== c);
    return rest.length === 0 || (solve(rest, rules, plan, rest)?.score ?? -Infinity) < plan.score;
  };
  /**
   * The best for these days. When it has only known concerts, the best with a new one that is worth its ride. When there
   * is none, or it isn't good for another reason, the best without its concerts: they must not hide others that are.
   */
  const best = (concerts: TripConcert[], days: TripDays, must: TripConcert[] = []): ScoredPlan | null => {
    const plan = solve(concerts, rules, days, must);
    if (!plan || isGood(plan)) return plan;
    if (plan.picks.every((c) => known.has(c.id))) {
      const joined = concerts.filter((c) => !known.has(c.id) && fitsDays(c, days)).flatMap((c) => {
        const p = solve(concerts, rules, days, [...must, c]);
        return p && isGood(p) && pays(c, p) ? [p] : [];
      });
      if (joined.length > 0) return joined.sort((a, b) => b.score - a.score)[0];
    }
    return must.length > 0 ? null : best(concerts.filter((c) => !plan.picks.includes(c)), days);
  };
  const found: (ScoredPlan | null)[] = [];
  const end = Math.max(...list.map((c) => c.last));
  // A concert on the last Friday is in the weekend of the Saturday after it
  for (let saturday = saturdayBefore(earliest); saturday <= end + 2 * DAY; saturday += 7 * DAY) {
    const then = (c: TripConcert) => c.day >= saturday - 2 * DAY && c.last < saturday + 8 * DAY; // the widest of them all
    const [all, close] = [list.filter(then), near.filter(then)];
    for (const days of WEEKS) found.push(best(all, from(saturday, days)));
    for (const days of WEEKENDS) found.push(best(close, from(saturday, days)));
  }
  // One that no such week can hold, a festival from Friday to Sunday say: the days around it
  for (const c of list) {
    const saturday = saturdayBefore(c.day);
    if ([-7, 0, 7].some((n) => WEEKS.some((days) => fitsDays(c, from(saturday + n * DAY, days))))) continue;
    const around = list.filter((o) => Math.abs(o.day - c.day) < 14 * DAY);
    for (const length of ['week', 'short'] as const) {
      const { plan } = versionOf(length, length === 'short' ? around.filter((o) => forShort(o.way, rules)) : around, rules, [c]);
      if (plan) found.push(best(around, plan, [c]));
    }
  }

  const good: ScoredPlan[] = [];
  const sorted = found
    .flatMap((p) => (p && p.out >= earliest ? { ...p, score: p.score - workdays(p) } : []))
    .sort((a, b) => b.score - a.score || a.out - b.out || a.back - b.back);
  for (const p of sorted) if (![...taken, ...good].some((t) => overlap(p, t))) good.push(p);
  return good;
}
