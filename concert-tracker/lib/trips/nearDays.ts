/**
 * Concerts just before and after a trip's days that go with all of its own (#406): a week goes from weekend to weekend, so
 * a favorite two days before it would go unnoticed. Pure functions, for server and browser.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { keepsWith, type Rules } from './cheaperDays';
import { costsOf } from './costs';
import type { Fare } from './fares';
import { atLeast, type Visa } from './visas';
import { byDay, canBe, fitsDays, heldBy, moveDays, swapIn, visasFor, wayProblems, worth, type Plan, type TripConcert } from './rules';

/** On so many days before the first and after the last one. */
export const NEAR_DAYS = 7;
/** The way there, and back, may take so many more. */
const WAY_DAYS = 3;

export interface NearConcert {
  concert: TripConcert;
  /** The trip with it, on the days it would have then. */
  plan: Plan;
  /** Euros: what all of it costs more; less than 0: less. */
  extra: number;
  /** What the trip takes at a border then and doesn't now, when that isn't easy: in another country, or on other days. */
  visa?: Visa;
}

/**
 * The user's concerts just outside the days of a plan, the best first. Not one that would cost a concert, a ticket or a bed of the plan.
 * `fare`: as in costsOf(). `waiting`: concerts of a saved trip that don't fit its days now. They are in it again on days they fit.
 */
export function nearConcerts(concerts: TripConcert[], plan: Plan, rules: Rules & { fare?: Fare | null }, waiting: TripConcert[] = []): NearConcert[] {
  const { picks } = plan;
  if (picks.length === 0) return [];
  const [ids, seen] = [new Set(picks.map((c) => c.id)), new Set(picks.flatMap((c) => c.acts.map((a) => a.id)))];
  const [first, last] = [picks[0].day, picks[picks.length - 1].last];
  const borders = new Map(visasFor(plan, rules).map((v) => [v.entry.area, v.state]));
  const [keeps, problems] = [keepsWith(plan, rules), wayProblems(plan)];
  const cost = (p: Plan) => costsOf(p, rules).total;
  const now = cost(plan);
  const hasBegun = plan.out <= rules.today;

  /** With as many days as now, if all of the plan fits then, else with as few more as it takes. */
  const planWith = (c: TripConcert): Plan | null => {
    const step = c.last < first ? -1 : 1;
    const { picks: all, gone } = swapIn(c, picks, rules);
    if (gone.length > 0) return null;
    const back = waiting.filter((w) => w.id !== c.id);
    const suits = (days: { out: number; back: number }): Plan | null => {
      const next = { ...days, picks: all };
      // Nobody has to leave on the day of the first concert who didn't before
      if ((days.out > plan.out && days.out >= first) || !canBe(days, plan, rules) || !fitsDays(c, days) || moveDays(plan, days).picks.length < picks.length) return null;
      const { there, back: home } = wayProblems(next);
      if ((there && there !== problems.there) || (home && home !== problems.back)) return null;
      if (heldBy(days, [...all, ...back]).some((h, i) => h.id !== all[i]?.id)) return null;
      return keeps(next) ? next : null;
    };
    for (let far = 1; far <= NEAR_DAYS + WAY_DAYS; far++) {
      const near = step < 0 ? { ...plan, out: plan.out - far * DAY } : { ...plan, back: plan.back + far * DAY };
      if (!fitsDays(c, near)) continue;
      for (let other = hasBegun ? 0 : far; other >= 0; other--) {
        const next = suits(step < 0 ? { out: near.out, back: plan.back - other * DAY } : { out: plan.out + other * DAY, back: near.back });
        if (next) return next;
      }
      // Longer still doesn't help
      return null;
    }
    return null;
  };

  return byDay(concerts)
    .filter((c) => !ids.has(c.id) && !c.delisted && !fitsDays(c, plan) && (c.last < first || c.day > last) && c.day >= plan.out - NEAR_DAYS * DAY && c.last <= plan.back + NEAR_DAYS * DAY && worth(c, seen) > 0)
    .flatMap((concert): NearConcert[] => {
      const next = planWith(concert);
      const visa = next && visasFor(next, rules).find(({ entry, state }) => !atLeast(state, 'arrival') && !atLeast(state, borders.get(entry.area) ?? 'arrival'));
      return next && visa?.state !== 'no' ? [{ concert, plan: next, extra: Math.round(cost(next) - now), visa: visa ?? undefined }] : [];
    })
    .sort((a, b) => worth(b.concert, seen) - worth(a.concert, seen) || a.concert.id - b.concert.id);
}
