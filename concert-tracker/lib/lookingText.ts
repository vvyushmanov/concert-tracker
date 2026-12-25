/** What a page says of the artists whose concerts are looked for (#350). For the browser, too: lib/concertSearch/soon.ts knows who they are. */
import type { Looking } from './concertSearch/soon';

const list = new Intl.ListFormat('en', { type: 'conjunction' });
const NAMED = 3;
const who = (artists: { name: string }[], more: boolean) => (artists.length <= NAMED ? list.format(artists.map((a) => a.name)) : `${artists.length} ${more ? 'more artists' : 'of your artists'}`);

/** Of all it is about, or only of one artist. Null: nothing to say. */
export function onlyOf(search: Looking | null, artistId?: number): Looking | null {
  const of = (all: Looking['looking']) => (artistId === undefined ? all : all.filter((a) => a.id === artistId));
  const [looking, later] = [of(search?.looking ?? []), of(search?.later ?? [])];
  return search && looking.length + later.length > 0 ? { looking, later, until: search.until } : null;
}

export function lookingText({ looking, later, until }: Looking): string {
  const now = looking.length > 0 && `Looking for concerts of ${who(looking, false)}…`;
  const from = until !== null && new Date(until * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const next = later.length > 0 && (from ? `This month's searches are used up: concerts of ${who(later, looking.length > 0)} are looked for from ${from} on.`
    : `Concerts of ${who(later, looking.length > 0)} are looked for over the next days.`);
  return [now, next].filter(Boolean).join(' ');
}
