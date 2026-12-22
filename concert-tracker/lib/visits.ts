/**
 * Visits to the concerts page (#40): what was there on the previous visit is
 * seen, what came later is new. Server only.
 *
 * A visit is a series of page loads with gaps under an hour. When a new visit
 * starts, everything up to the last page load of the previous one is seen, and
 * that line stays for the whole visit: a reload keeps the markers.
 *
 * The page render only reads (getVisit); the browser reports the load
 * (POST /api/visits → recordPageLoad).
 */
import { prisma } from '@/lib/prisma';

export const VISIT_GAP_SECONDS = 60 * 60;
/**
 * A concert gets its createdAt a moment before its transaction is committed: one
 * added just before a page load may not have been on that page.
 */
export const COMMIT_LAG_SECONDS = 60;

export interface VisitState {
  /** The last load of the page; null before the first visit. */
  lastLoadAt: number | null;
  /** Concerts added after this are new. */
  seenUntil: number | null;
}

/** The state after a page load at `now`. A first visit has seen everything there is. */
export function afterPageLoad(s: VisitState, now: number): { lastLoadAt: number; seenUntil: number } {
  if (s.lastLoadAt === null) return { lastLoadAt: now, seenUntil: Math.max(now, s.seenUntil ?? 0) };
  const newVisit = now - s.lastLoadAt >= VISIT_GAP_SECONDS;
  const previous = s.lastLoadAt - COMMIT_LAG_SECONDS;
  const seenUntil = s.seenUntil ?? previous;
  return {
    lastLoadAt: Math.max(now, s.lastLoadAt),
    // max(): "mark all as seen" may already be past the previous visit.
    seenUntil: newVisit ? Math.max(seenUntil, previous) : seenUntil,
  };
}

export interface Visit {
  /** The server's time of this render, for POST /api/visits. */
  loadedAt: number;
  seenUntil: number;
  /** Nothing is new on a first visit: there is no previous one to compare with. */
  first: boolean;
}

const stateOf = (userId: number) =>
  prisma.user.findUnique({ where: { id: userId }, select: { lastLoadAt: true, seenUntil: true } });

/** The line between seen and new for a render at `now`. Writes nothing. */
export async function getVisit(userId: number, now: number): Promise<Visit> {
  const s = (await stateOf(userId)) ?? { lastLoadAt: null, seenUntil: null };
  return { loadedAt: now, seenUntil: afterPageLoad(s, now).seenUntil, first: s.lastLoadAt === null };
}

/** Record a load of the page rendered at `loadedAt`. */
export async function recordPageLoad(userId: number, loadedAt: number): Promise<void> {
  // Another tab, or "mark all as seen", may write in between: then start from its state.
  for (let i = 0; i < 3; i++) {
    const before = await stateOf(userId);
    if (!before) return;
    const { count } = await prisma.user.updateMany({ where: { id: userId, ...before }, data: afterPageLoad(before, loadedAt) });
    if (count > 0) return;
  }
}

/** "Mark all as seen": everything added up to `until`, the time the page on screen was rendered. */
export async function markSeen(userId: number, until: number): Promise<void> {
  await prisma.user.updateMany({
    where: { id: userId, OR: [{ seenUntil: null }, { seenUntil: { lt: until } }] },
    data: { seenUntil: until },
  });
}
