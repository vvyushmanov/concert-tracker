/**
 * Whom the search asks about next (#344). Pure: no database.
 *
 * Every artist that somebody follows, once for all users: a week after the last answer when they have a concert to come,
 * else after four. Out of turn, but never twice within a week:
 *  - `followed`: somebody has followed them since the last answer, or nobody was ever asked;
 *  - `country`: a follower has a country on their list that no answer was asked for (the usual ones always are, isUsual());
 *  - `lost`: a concert of theirs has vanished since then: it may have moved, or be on another page.
 *
 * At once, not in the daily run (#350, soonDue()): an artist somebody has just followed, and a new country far away.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';

export type Why = 'followed' | 'country' | 'lost' | 'round';

export interface Follower {
  userId: number;
  since: number;
  /** Countries beyond the usual ones on their list → since when. */
  beyond?: ReadonlyMap<string, number>;
  isFavorite?: boolean;
  /** In 12 months. */
  plays?: number;
}
export interface Followed {
  id: number;
  name: string;
  followers: Follower[];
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
  /** Asked at once, for this user. */
  userId?: number;
}

/** The runs of two days don't begin at the same minute. */
const HALF_A_DAY = DAY / 2;
const WEEK = 7 * DAY - HALF_A_DAY;
const FOUR_WEEKS = 28 * DAY - HALF_A_DAY;
const AFTER_FAILURES = [1, 2, 4, 7].map((days) => days * DAY - HALF_A_DAY);

/** A question has ten minutes (claude.ts): one that is older has nobody who waits for its answer. */
export const DEAD_AFTER_S = 15 * 60;
/** Another run, or another process, is asking just now. */
const isUnderWay = ({ search }: Followed, now: number): boolean =>
  search !== null && search.askedAt !== null && search.askedAt > (search.answeredAt ?? 0) && now - search.askedAt < DEAD_AFTER_S;

/** When it is their turn again. `failures`: in a row, this one included. */
export const nextAfter = (askedAt: number, { failures = 0, isActive }: { failures?: number; isActive: boolean }): number =>
  askedAt + (failures > 0 ? AFTER_FAILURES[Math.min(failures, AFTER_FAILURES.length) - 1] : isActive ? WEEK : FOUR_WEEKS);

function whyNow(artist: Followed, now: number): Why | null {
  const { followers, beyond, lostAt, search } = artist;
  const answered = search?.answeredAt ?? null;
  if (isUnderWay(artist, now)) return null;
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

// -- at once --------------------------------------------------------------------------

/** What a follow or a country is still new for: the daily run has it by then. */
const NEW_FOR = DAY;
/** Countries are chosen one press at a time: the artists are asked about once, for all of them. */
const CHOOSING = 90;

/** What a user may still bring at once, and what they have brought in the last 24 hours. */
export interface Allowance {
  left: number;
  today: number;
}

/** What the last answer said still holds. */
export const isKnown = (search: Followed['search'], now: number): boolean => search !== null && search.answeredAt !== null && now - search.answeredAt < FOUR_WEEKS;

/** What this follower has done lately that nobody was asked for yet. */
function whySoon(artist: Followed, { since, beyond = new Map() }: Follower, now: number, choosing: number): Why | null {
  const { search } = artist;
  const isNew = (at: number) => at > now - NEW_FOR;
  if (!isKnown(search, now) && isNew(since)) return 'followed';
  const missing = [...beyond].filter(([country]) => artist.beyond.includes(country) && !search?.beyond.includes(country));
  return missing.some(([, at]) => isNew(Math.max(at, since))) && Math.max(...beyond.values()) <= now - choosing ? 'country' : null;
}

/**
 * Who is asked about at once, the next one first: for whoever has had the fewest questions today, of their artists the
 * favorites first, then those without any concert, then the most played.
 */
export function soonDue(artists: Followed[], { now, allowance, choosing = CHOOSING }: { now: number; allowance: ReadonlyMap<number, Allowance>; choosing?: number }): (Due & { userId: number })[] {
  const all = artists.flatMap((artist) => {
    if (isUnderWay(artist, now) || (artist.search && artist.search.failures > 0 && artist.search.nextAt > now)) return [];
    return artist.followers.flatMap((follower) => {
      const why = whySoon(artist, follower, now, choosing);
      return why ? [{ artist, why, follower }] : [];
    });
  });
  const today = (f: Follower) => allowance.get(f.userId)?.today ?? 0;
  all.sort(({ artist: a, follower: f }, { artist: b, follower: g }) => today(f) - today(g) || f.userId - g.userId
    || Number(g.isFavorite ?? false) - Number(f.isFavorite ?? false) || Number(a.isActive) - Number(b.isActive) || (g.plays ?? 0) - (f.plays ?? 0) || f.since - g.since || a.id - b.id);
  const taken = new Set<number>();
  const brought = new Map<number, number>();
  return all.flatMap(({ artist, why, follower: { userId } }) => {
    const count = brought.get(userId) ?? 0;
    if (taken.has(artist.id) || count >= (allowance.get(userId)?.left ?? 0)) return [];
    taken.add(artist.id);
    brought.set(userId, count + 1);
    return [{ artist, why, userId }];
  });
}
