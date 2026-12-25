/**
 * A concert somebody claims, held against the pages it was found on (#347): opens them and says whether it is
 * there. The one way into this folder for what stores concerts from a search.
 */
import { check, type Claim, type Missing, type Said } from './check';
import { openPage, type Opened } from './openPage';
import { readPage, type Page } from './page';

export type Verdict =
  /** `pages`: which of them say so. `said` is what any of these says besides. */
  | { kind: 'confirmed'; pages: string[]; said: Said; ticketUrl?: string }
  | { kind: 'not there'; missing: Missing }
  /** Nothing is known. `again`: it may work later. */
  | { kind: 'unopened'; why: string; again: boolean };

/** So many pages of one claim are read. */
export const MOST_PAGES = 3;

export type Unopened = Opened & { kind: 'unopened' };
/** The site has taken the page down. */
export const isTakenDown = ({ why }: Unopened): boolean => why === 'HTTP 404' || why === 'HTTP 410';
export type Reader = (url: string) => Promise<Page | Unopened>;

/** Opens pages and reads each once: the concerts of one artist are often all on the same. For one search's answer, not for longer: it keeps them. */
export function reader(signal?: AbortSignal, open: (url: string, signal?: AbortSignal) => Promise<Opened> = openPage): Reader {
  const pages = new Map<string, Promise<Page | Unopened>>();
  const read = async (url: string): Promise<Page | Unopened> => {
    const opened = await open(url, signal);
    if (opened.kind === 'unopened') return opened;
    try {
      return readPage(opened.html, opened.url, opened.on);
    } catch (e) {
      if (e instanceof RangeError) return { kind: 'unopened', why: 'made of too much', again: false };
      throw e;
    }
  };
  return (url) => {
    let page = pages.get(url);
    if (!page) pages.set(url, page = read(url));
    return page;
  };
}

export async function verify(claim: Claim, urls: string[], read: Reader): Promise<Verdict> {
  let confirmed: Verdict & { kind: 'confirmed' } | undefined;
  let missing: Missing | undefined;
  let unopened: Unopened | undefined;
  let isCancelled = false;
  for (const url of [...new Set(urls)].slice(0, MOST_PAGES)) {
    const page = await read(url);
    if ('kind' in page) {
      if (!unopened || (page.again && !unopened.again)) unopened = page;
      continue;
    }
    const finding = check(claim, page);
    if (finding.kind === 'not there') { missing ??= finding.missing; isCancelled ||= finding.missing === 'cancelled'; continue; }
    const { said, ticketUrl } = finding;
    if (!confirmed) confirmed = { kind: 'confirmed', pages: [page.url], said, ticketUrl };
    else if (!confirmed.pages.includes(page.url)) { // two addresses can lead to one page
      const before = confirmed.said;
      confirmed = {
        kind: 'confirmed',
        pages: [...confirmed.pages, page.url],
        said: { lastDay: before.lastDay || said.lastDay, venue: before.venue || said.venue, eventName: before.eventName || said.eventName, lineup: [...new Set([...before.lineup, ...said.lineup])] },
        ticketUrl: confirmed.ticketUrl ?? ticketUrl,
      };
    }
  }
  if (isCancelled) return { kind: 'not there', missing: 'cancelled' }; // the others may not have noticed yet
  if (confirmed) return confirmed;
  // A page that may open later may have it: the claim isn't refuted yet
  if (missing !== undefined && !unopened?.again) return { kind: 'not there', missing };
  return unopened ?? { kind: 'unopened', why: 'no page named', again: false };
}
