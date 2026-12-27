/**
 * Is a concert on, as its sources have it (#349)? Pure, no database.
 *
 * Each source says so for itself (ConcertSource.goneAt): a listing is gone when the crawls miss it (lib/delisted.ts),
 * what a search has found when its pages no longer name it (lib/lookAgain.ts). A source that hasn't been looked at for
 * two weeks says nothing any more: a crawl that is switched off, a page that doesn't open.
 */
import { isListing } from '@/lib/sameShow';

const DAY = 24 * 3600;
/** Two looks at a page, a week apart, and a day for one that comes late. */
const SAYS_FOR_S = 15 * DAY;

export interface Seen {
  sourceId: string;
  goneAt: number | null;
  lastSeenAt: number;
  listedAt: number | null;
}

/** When it had the concert last, written then or not. */
export const seenAt = ({ lastSeenAt, listedAt }: Pick<Seen, 'lastSeenAt' | 'listedAt'>): number => Math.max(lastSeenAt, listedAt ?? 0);

/**
 * `on`: one source has it. `gone`: none has, and either all of its listings are gone, or all that searches have found: a
 * listing that is gone was perhaps posted again under another number, which nobody has looked at for a while. `unknown`:
 * nobody says anything, so it stays what it was.
 */
export function standingOf(sources: Seen[], now: number): 'on' | 'gone' | 'unknown' {
  if (sources.some((s) => s.goneAt === null && seenAt(s) > now - SAYS_FOR_S)) return 'on';
  const isOver = (some: Seen[]) => some.length > 0 && some.every((s) => s.goneAt !== null);
  return isOver(sources.filter((s) => isListing(s.sourceId))) || isOver(sources.filter((s) => !isListing(s.sourceId))) ? 'gone' : 'unknown';
}
