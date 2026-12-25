/**
 * Which sites a search must not use (#344). The closed ones always; besides them those our own check can't read:
 * what the search finds there is paid for and never stored, and told to look elsewhere it finds the same dates on a
 * page that can be read (#342). Pure: the attempts come from what was written down with each claim.
 */
import { CLOSED_SITES, siteOf } from '@/lib/pageCheck/sites';
import type { PageSeen } from './check';

/** Where everybody has a site of their own: one band's says nothing about the next one's. */
const SHARED = new Set(['wordpress.com', 'blogspot.com', 'bandcamp.com', 'tumblr.com', 'wixsite.com', 'weebly.com', 'jimdofree.com', 'jimdosite.com', 'squarespace.com',
  'webnode.page', 'substack.com', 'github.io', 'carrd.co', 'bandzoogle.com', 'bigcartel.com', 'myshopify.com', 'webflow.io', 'netlify.app', 'vercel.app', 'google.com']);

/** The site an address belongs to, as it is counted and left out. */
export function countedSite(address: string): string {
  const host = new URL(address).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  const { site } = siteOf(host);
  return SHARED.has(site) ? host : site;
}

/** A site in one answer: could at least one of its pages be read, and did it show days? What only failed for the moment is none. */
export interface Attempt {
  site: string;
  /** Unix seconds. */
  at: number;
  good: boolean;
}

/** What the trials of December 2026 couldn't read. It counts as three answers in vain, so each gets another chance, like any other. */
const TRIALS = ['concertarchives.org', 'shazam.com', 'jambase.com', 'festivaly.eu', 'infoconcert.com', 'oazis.app', 'timeforgig.com', 'seatgeek.com', 'eventworld.com',
  'axs.com', 'ticketweb.com', 'shotgun.live', 'ticketsea.com', 'seatpick.com', 'concertfix.com'];
const TRIALS_AT = Date.UTC(2026, 11, 25) / 1000;

const DAY_S = 86_400;
const IN_VAIN = 3;
/** After so long a site is tried again: it may have changed. In vain once more, it is out for as long again. */
const ANOTHER_CHANCE_S = 42 * DAY_S;
/** The API refuses a list that is too long; nobody says how long that is. */
const MOST = 60;
const isDomain = (site: string) => /^([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(site);

/** The last three answers or more were in vain, on two days or more: on one day it may have been our own connection. */
export function sitesToLeaveOut(attempts: Attempt[], now: number): string[] {
  const vain = new Map(TRIALS.map((site) => [site, { answers: IN_VAIN, first: TRIALS_AT - DAY_S, last: TRIALS_AT }]));
  for (const { site, at, good } of [...attempts].sort((a, b) => a.at - b.at)) {
    if (good) { vain.delete(site); continue; }
    const before = vain.get(site);
    vain.set(site, { answers: (before?.answers ?? 0) + 1, first: before?.first ?? at, last: Math.max(before?.last ?? 0, at) });
  }
  const useless = [...vain].filter(([, v]) => v.answers >= IN_VAIN && v.last - v.first >= DAY_S && now - v.last < ANOTHER_CHANCE_S)
    .sort(([a, x], [b, y]) => y.answers - x.answers || (a < b ? -1 : 1)).map(([site]) => site);
  return [...new Set([...CLOSED_SITES, ...useless])].filter(isDomain).slice(0, MOST);
}

/** What the pages of each answer say of their sites (SearchClaim.pages). */
export function attemptsOf(claims: { answerId: number; at: number; pages: PageSeen[] }[]): Attempt[] {
  const all = new Map<string, Attempt>();
  for (const { answerId, at, pages } of claims) {
    for (const { site, days, again } of pages) {
      if (again) continue;
      const key = `${answerId} ${site}`;
      all.set(key, { site, at, good: days || (all.get(key)?.good ?? false) });
    }
  }
  return [...all.values()];
}
