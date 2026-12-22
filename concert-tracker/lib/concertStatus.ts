/**
 * What a user decided about a concert (#35): nothing, "interested" (thinking
 * about it, the star) or "going" (tickets bought, the ticket). Mirrors the
 * Prisma enum `ConcertStatus`; kept apart from it so client code doesn't pull
 * in the Prisma client.
 */

export const CONCERT_STATUSES = ['NONE', 'INTERESTED', 'GOING'] as const;
export type ConcertStatus = (typeof CONCERT_STATUSES)[number];
/** A status that means something was marked. */
export type SavedStatus = Exclude<ConcertStatus, 'NONE'>;

/** The marks, in the order the buttons show them. */
export const SAVED_STATUSES: readonly SavedStatus[] = ['INTERESTED', 'GOING'];

export const STATUS_LABEL: Record<SavedStatus, string> = {
  INTERESTED: 'Interested',
  GOING: 'Going',
};

export function isConcertStatus(v: unknown): v is ConcertStatus {
  return typeof v === 'string' && (CONCERT_STATUSES as readonly string[]).includes(v);
}

/** "Saved" is a filter over both marks. */
export function isSaved(status: ConcertStatus | undefined): status is SavedStatus {
  return status === 'INTERESTED' || status === 'GOING';
}

/**
 * No artist the user follows is on the bill: only the mark keeps the concert on the list
 * (#123). The act dropped out, or the user unfollowed it, or never followed one of them
 * (a friend's concert); which of these, nobody has stored.
 */
export function onlyMarked(c: { status?: ConcertStatus; artists?: { artist: { followed?: boolean } }[] | null }): boolean {
  return isSaved(c.status) && !(c.artists ?? []).some((a) => a.artist.followed);
}

/** One tap on a mark: sets it, moves to it from the other one, or clears it when it's on. */
export function nextStatus(current: ConcertStatus, tapped: SavedStatus): ConcertStatus {
  return current === tapped ? 'NONE' : tapped;
}

/** The stronger of several people's marks: going beats interested. */
export function strongestStatus(statuses: ConcertStatus[]): ConcertStatus {
  if (statuses.includes('GOING')) return 'GOING';
  return statuses.includes('INTERESTED') ? 'INTERESTED' : 'NONE';
}

export interface StatusPerson {
  name: string;
  status: ConcertStatus;
}

/** Who is going and who is interested, for the map: [["Going", ["You", "mira"]], …]; empty groups left out. */
export function peopleByStatus(people: StatusPerson[]): [string, string[]][] {
  return (['GOING', 'INTERESTED'] as const)
    .map((s): [string, string[]] => [STATUS_LABEL[s], people.filter((p) => p.status === s).map((p) => p.name)])
    .filter(([, names]) => names.length > 0);
}
