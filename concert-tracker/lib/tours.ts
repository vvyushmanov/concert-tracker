/** Which concerts make one tour. Pure functions, no React. */
import { normalizeText } from './concertList';
import { isFestival, primaryArtist, type RowConcert } from './concertRow';

export interface TourConcert extends RowConcert {
  id: number;
}

/**
 * The same event name with the same primary artist is one tour. A festival is
 * on its own: next year's edition is another event. Letter case, accents,
 * punctuation and spacing don't matter: "Tour 2027 – Europe" = "TOUR 2027 - EUROPE".
 */
export function tourKey(c: TourConcert): string {
  if (isFestival(c)) return `festival:${c.id}`;
  const plain = (s: string) => normalizeText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return `${plain(primaryArtist(c)?.name ?? '')}|${plain(c.eventName)}`;
}
