/**
 * Whom the search asks about next (#344). Pure: no database.
 *
 * Every artist that somebody follows, once for all users: a week after the last answer when they have a concert to come,
 * else after four. Out of turn, but never twice within a week:
 *  - `followed`: somebody has followed them since the last answer, or nobody was ever asked;
 *  - `country`: a follower has a country on their list that no answer was asked for (the usual ones always are, isUsual());
 *  - `lost`: a concert of theirs has vanished since then: it may have moved, or be on another page.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';

export type Why = 'followed' | 'country' | 'lost' | 'round' | 'hand';

export interface Followed {
  id: number;
  name: string;
  followers: { userId: number; since: number }[];
  /** Countries beyond the usual ones that a follower has on their list (ISO codes). */
  beyond: string[];
  /** They have a concert to come, whoever knows it. */
  isActive: boolean;
  /** Since when a source misses one of their concerts to come: the last one. */
  lostAt: number | null;
  /** Null: nobody was asked yet. */
  search: { nextAt: number; askedAt: number | null; answeredAt: number | null; failures: number; beyond: string[] } | null;
}
export interface Due {
  artist: Followed;
  why: Why;
}

/** The runs of two days don't begin at the same minute. */
const HALF_A_DAY = DAY / 2;
const WEEK = 7 * DAY - HALF_A_DAY;
const FOUR_WEEKS = 28 * DAY - HALF_A_DAY;
const AFTER_FAILURES = [1, 2, 4, 7].map((days) => days * DAY - HALF_A_DAY);

/** When it is their turn again. `failures`: in a row, this one included. */
export const nextAfter = (askedAt: number, { failures = 0, isActive }: { failures?: number; isActive: boolean }): number =>
  askedAt + (failures > 0 ? AFTER_FAILURES[Math.min(failures, AFTER_FAILURES.length) - 1] : isActive ? WEEK : FOUR_WEEKS);

function whyNow({ followers, beyond, lostAt, search }: Followed, now: number): Why | null {
  const answered = search?.answeredAt ?? null;
  if (search && search.failures > 0 && search.nextAt > now) return null;
  if (!search || answered === null) return !search || search.nextAt <= now ? 'followed' : null;
  if (now - answered < WEEK) return null;
  if (followers.some((f) => f.since > answered)) return 'followed';
  if (beyond.some((country) => !search.beyond.includes(country))) return 'country';
  if (lostAt !== null && lostAt > answered) return 'lost';
  return search.nextAt <= now ? 'round' : null;
}

const ORDER: Why[] = ['followed', 'country', 'lost', 'round'];

/** All that are due, the most urgent first. `newPerUser`: of those that one user alone brings so many, the rest another day. */
export function whoIsDue(artists: Followed[], { now, newPerUser }: { now: number; newPerUser: number }): { due: Due[]; later: number } {
  const due = artists.flatMap((artist) => {
    const why = artist.followers.length > 0 && whyNow(artist, now);
    return why ? [{ artist, why }] : [];
  });
  // First whom most wait for, then whoever has waited longest
  const waits = ({ artist }: Due) => artist.search?.answeredAt ?? Math.min(...artist.followers.map((f) => f.since));
  due.sort((a, b) => ORDER.indexOf(a.why) - ORDER.indexOf(b.why)
    || (a.why === 'round' ? 0 : b.artist.followers.length - a.artist.followers.length) || waits(a) - waits(b) || a.artist.id - b.artist.id);
  const brought = new Map<number, number>();
  const today = due.filter(({ artist: { followers }, why }) => {
    if (followers.length > 1 || (why !== 'followed' && why !== 'country')) return true;
    const count = (brought.get(followers[0].userId) ?? 0) + 1;
    brought.set(followers[0].userId, count);
    return count <= newPerUser;
  });
  return { due: today, later: due.length - today.length };
}
