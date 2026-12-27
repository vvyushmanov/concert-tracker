/**
 * How complete an answer is (#344, #348): held against the concerts of the artist that the crawl has. The crawl has only
 * metal, and not all of it, but nobody who made the answer knew what it has. Pure.
 */
export interface KnownConcert {
  id: number;
  /** ISO code. */
  country: string;
  from: number;
  to: number;
}
export interface ClaimDays {
  country: string | null;
  from: number;
  to: number;
  isConfirmed: boolean;
}

/** By country and day: on one day an artist is in one place, and cities are spelled in many ways. */
export function measure(known: KnownConcert[], claims: ClaimDays[]): { known: number; named: number; confirmed: number; missed: number[] } {
  const has = (c: KnownConcert, some: ClaimDays[]) => some.some((n) => n.country === c.country && n.from <= c.to && c.from <= n.to);
  const missed = known.filter((c) => !has(c, claims)).map((c) => c.id);
  return { known: known.length, named: known.length - missed.length, confirmed: known.filter((c) => has(c, claims.filter((n) => n.isConfirmed))).length, missed };
}
