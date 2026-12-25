/** Where to read more about a concert: the pages of its sources (#345), one per site. And who has dropped it (#349). */

export interface SourceLink {
  url: string;
  /** "concerts-metal.com": what tells one link from the next. */
  site: string;
}

interface SourcePages {
  eventUrl: string;
  goneAt: number | null;
  /** JSON, the pages that name the concert, as our own check has seen them; of a search only. */
  pages?: string | null;
}

/** The site of an address, without what only says which copy of it: "en.concerts-metal.com" is concerts-metal.com. */
function siteOf(address: string): string | null {
  try {
    const { protocol, hostname } = new URL(address);
    return /^https?:$/.test(protocol) ? hostname.replace(/^(?:www|en)\.(?=[^.]+\.)/, '') : null;
  } catch {
    return null;
  }
}

function listOf(pages: string | null | undefined): string[] {
  try {
    const list: unknown = JSON.parse(pages ?? '[]');
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

/** The sites that had the concert and don't any more, while none of their other pages does. */
export function goneSites(sources: SourcePages[]): string[] {
  const sites = (some: SourcePages[]) => new Set(some.flatMap((s) => [s.eventUrl, ...listOf(s.pages)]).flatMap((url) => siteOf(url) ?? []));
  const here = sites(sources.filter((s) => s.goneAt === null));
  return [...sites(sources.filter((s) => s.goneAt !== null))].filter((site) => !here.has(site));
}

/** The concert's own address first, whatever became of it. A source that no longer has the concert is left out. */
export function sourceLinks(eventUrl: string, sources: SourcePages[]): SourceLink[] {
  const links = new Map<string, SourceLink>();
  const theirs = sources.filter((s) => s.goneAt === null).flatMap((s) => [s.eventUrl, ...listOf(s.pages)]);
  for (const url of [eventUrl, ...theirs]) {
    const site = siteOf(url);
    if (site && !links.has(site)) links.set(site, { url, site });
  }
  return [...links.values()];
}
