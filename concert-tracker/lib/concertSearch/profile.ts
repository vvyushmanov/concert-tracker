/**
 * What MusicBrainz says of an artist, as the search keeps it (`ArtistSearch`): their own site, which one of that name
 * they are, and what else pages call them. The run looks it up (job.ts), and so does a follow by name (lib/artistLookup.ts).
 */
import { otherNames } from '@/lib/artistNames';
import { cut } from '@/lib/cut';
import { isClosedSite, isNotForTickets } from '@/lib/pageCheck/sites';
import type { Profile } from '@/lib/providers/musicbrainz';

/** `ours`: the name we have. Null: it knows nobody of that MBID. */
export function profileRow(found: Profile | null, ours: string, now: number) {
  const isOwn = (s: string) => s.length <= 500 && /^https?:\/\//.test(s) && URL.canParse(s) && !isClosedSite(new URL(s).hostname) && !isNotForTickets(new URL(s).hostname); // no "site" that is a page on Facebook
  const names = found ? otherNames(ours, found) : [];
  return {
    site: found?.sites.find(isOwn) ?? null,
    about: found?.about ? cut(found.about, 255) : null,
    names: names.length > 0 ? JSON.stringify(names) : null,
    lookedUpAt: now,
  };
}
