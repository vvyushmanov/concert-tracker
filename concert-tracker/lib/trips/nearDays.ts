/**
 * Concerts just before and after a trip's days that go with all of its own (#406): a week goes from weekend to weekend, so
 * a favorite two days before it would go unnoticed. Pure functions, for server and browser.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { keepsWith, type Rules } from './cheaperDays';
import { costsOf } from './costs';
import { atLeast, visasOf, type Visa } from './visas';
import { byDay, canBe, fitsDays, moveDays, swapIn, visasFor, wayProblems, worth, type Plan, type TripConcert } from './rules';

/** So many days before the first and after the last day. */
export const NEAR_DAYS = 7;

export interface NearConcert {
  concert: TripConcert;
  /** The trip with it, on the days it would have then. */
  plan: Plan;
  /** Euros: what all of it costs more; less than 0: less. */
  extra: number;
  /** What it takes to get there, when the trip has nothing like it yet and it isn't easy. */
  visa?: Visa;
}

/** The user's concerts just outside the days of a plan, the best first. Not one that would cost a concert, a ticket or a bed of the plan. */
export function nearConcerts(concerts: TripConcert[], plan: Plan, rules: Rules): NearConcert[] {
  const { picks } = plan;
  if (picks.length === 0) return [];
  const [ids, seen] = [new Set(picks.map((c) => c.id)), new Set(picks.flatMap((c) => c.acts.map((a) => a.id)))];
  const [first, last] = [picks[0].day, picks[picks.length - 1].last];
  const areas = new Set(visasFor(plan, rules).map((v) => v.entry.area));
  const [keeps, problems] = [keepsWith(plan, rules), wayProblems(plan)];
  // A price somebody saw is for the days as they are
  const cost = (p: Plan) => costsOf(p, { ...rules, fare: null }).total;
  const now = cost(plan);

  /** With as many days as now, if all of the plan fits then, else with as few more as it takes. */
  const planWith = (c: TripConcert): Plan | null => {
    const step = c.last < first ? -1 : 1;
    const { picks: all, gone } = swapIn(c, picks, rules);
    if (gone.length > 0) return null;
    const suits = (days: { out: number; back: number }): Plan | null => {
      const next = { ...days, picks: all };
      // Nobody has to leave on the day of the first concert who didn't before
      if ((days.out > plan.out && days.out >= first) || !canBe(days, plan, rules) || !fitsDays(c, days) || moveDays(plan, days).picks.length < picks.length) return null;
      const { there, back } = wayProblems(next);
      return (there && there !== problems.there) || (back && back !== problems.back) || !keeps(next) ? null : next;
    };
    for (let far = 1; far <= NEAR_DAYS; far++) {
      const near = step < 0 ? { ...plan, out: plan.out - far * DAY } : { ...plan, back: plan.back + far * DAY };
      if (!fitsDays(c, near)) continue;
      for (let other = far; other >= 0; other--) {
        const next = suits(step < 0 ? { out: near.out, back: plan.back - other * DAY } : { out: plan.out + other * DAY, back: near.back });
        if (next) return next;
      }
      // Longer still doesn't help
      return null;
    }
    return null;
  };

  return byDay(concerts)
    .filter((c) => !ids.has(c.id) && !c.delisted && !fitsDays(c, plan) && (c.last < first || c.day > last) && worth(c, seen) > 0)
    .flatMap((concert): NearConcert[] => {
      const visa = visasOf(rules.visas, [concert.city.country], plan, rules.today).find((v) => !areas.has(v.entry.area) && !atLeast(v.state, 'arrival'));
      const next = visa?.state === 'no' ? null : planWith(concert);
      return next ? [{ concert, plan: next, extra: Math.round(cost(next) - now), visa }] : [];
    })
    .sort((a, b) => worth(b.concert, seen) - worth(a.concert, seen) || a.concert.id - b.concert.id);
}
