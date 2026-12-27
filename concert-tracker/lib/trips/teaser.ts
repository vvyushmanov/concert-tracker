/** What a concert says about a trip around it (#216). Server only. */
import { planHref } from './address';
import { costsOf } from './costs';
import { currentIds, loadTrip, type Problem } from './load';
import { daysOf, firstVersion, missed, tooLate, TWO_WEEKS_DAYS, versionOf, visasFor, type Length, type TripDays } from './rules';
import { missedText } from './view';
import { visaText, type Visa } from './visas';

export type TripTeaser =
  | { problem: Problem; why?: undefined }
  /** No trip can hold it. */
  | { problem: 'late' | 'unfit'; why: string }
  | (TripDays & {
      problem?: undefined;
      href: string;
      /** The days with a concert on them. */
      busy: number[];
      /** The other concerts, by day. */
      others: { who: string; city: string }[];
      euros: number;
      /** So many tickets aren't in it: nobody knows their price. */
      unpriced: number;
      /** What the user is going to on these days, elsewhere; '' if nothing. */
      missed: string;
      /** Each border, the worst first; empty without a passport. */
      visas: (Pick<Visa, 'state' | 'by'> & { name: string; text: string })[];
    });

export async function getTripTeaser(userId: number, concertId: number, now?: number): Promise<TripTeaser> {
  const address = { must: await currentIds([concertId]), length: null, days: null, picks: [] };
  const trip = await loadTrip(userId, address, now);
  if ('problem' in trip) return { problem: trip.problem };
  const { concerts, rules } = trip;
  const must = concerts.filter((c) => address.must.includes(c.id));
  const version = (length: Length) => versionOf(length, concerts, rules, must);
  const plan = firstVersion(version)?.plan;
  if (!plan) return { problem: tooLate(must, rules) ? 'late' : 'unfit', why: version(rules.maxDays >= TWO_WEEKS_DAYS ? 'two' : 'week').no! };
  const costs = costsOf(plan, rules);
  const gone = missed(plan, rules.going);
  return {
    out: plan.out,
    back: plan.back,
    href: planHref(address),
    busy: plan.picks.flatMap(daysOf),
    others: plan.picks.filter((c) => !must.includes(c)).map((c) => ({ who: c.who, city: c.city.name })),
    euros: costs.total,
    unpriced: costs.unpriced.length,
    missed: gone.length > 0 ? missedText(gone) : '',
    visas: visasFor(plan, rules).map((v) => ({ state: v.state, by: v.by, name: v.entry.name, text: visaText(v) })),
  };
}
