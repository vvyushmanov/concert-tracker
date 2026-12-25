/**
 * What the search asked, found, lost and cost (#348), from the rows of its questions and of the concerts they named. One
 * set of numbers for the admin's page and for whoever improves the search (/api/ingest/search). Pure: rows in,
 * numbers out; numbersData.ts reads them.
 */
import { fold, noVenue } from '@/lib/sameShow';
import { DOLLAR } from './engine';
import type { PageSeen } from './check';

export interface ClaimRow {
  id: number;
  day: number | null;
  city: string;
  country: string | null;
  /** As the answer has it. */
  venue: string | null;
  verdict: string | null;
  why: string | null;
  pages: PageSeen[];
  fate: string | null;
  dry: boolean;
  concertId: number | null;
  judged: string | null;
}
export interface AnswerRow {
  id: number;
  artistId: number | null;
  name: string;
  model: string;
  question: number;
  check: number;
  state: 'ASKED' | 'ANSWERED' | 'CHECKED' | 'FAILED';
  failure: string | null;
  askedAt: number;
  /** For somebody who waited for it (#350). */
  atOnce: boolean;
  seconds: number | null;
  /** Millionths of a dollar. */
  price: number;
  guessed: boolean;
  known: number | null;
  knownNamed: number | null;
  knownSeen: number | null;
  claims: ClaimRow[];
}

export type Count = [what: string, count: number];
/** The most frequent first. */
export function counted(all: (string | null | undefined)[]): Count[] {
  const counts = new Map<string, number>();
  for (const what of all) if (what) counts.set(what, (counts.get(what) ?? 0) + 1);
  return [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
}

export interface Numbers {
  asked: number;
  atOnce: number;
  answered: number;
  failed: Count[];
  /** In dollars. */
  spent: number;
  /** Questions whose price nobody knows: counted at the highest it can be. */
  guessed: number;
  /** The one in the middle. */
  seconds: number | null;
  /** The way of a concert: named → worth a look → a page of it opened → seen on it. */
  named: number;
  worthALook: number;
  opened: number;
  confirmed: number;
  /** What became of the confirmed ones, or would have: each concert once, though three answers name it. */
  added: number;
  joined: number;
  again: number;
  /** The writer didn't take it. */
  rejected: number;
  waiting: number;
  /** Nothing of it was stored: the search only counts. */
  dry: boolean;
  /** Where the others were lost, and why. */
  lost: { at: string; why: string; count: number }[];
  /** Against the concerts of these artists that the crawl knew. */
  known: number;
  knownNamed: number;
  knownConfirmed: number;
  /** Who was asked twice: how many concerts to come that one answer had, seen on a page, the next had again. */
  steady: { had: number; again: number };
  judged: { right: number; wrong: number };
}

const sum = <T>(all: T[], of: (one: T) => number): number => all.reduce((n, one) => n + of(one), 0);
const eveningOf = (c: ClaimRow): string => `${c.day} ${c.country} ${fold(c.city)}`;

/** Whom a question was about. An artist that nobody follows any more may be gone from the app: then by the name. */
export const whoOf = ({ artistId, name }: Pick<AnswerRow, 'artistId' | 'name'>): number | string => artistId ?? name;

/**
 * How many concerts these would have become. Two artists in one city on one day are one evening only in the same house or
 * on the same page: in Berlin there are many a night.
 */
function evenings(claims: (ClaimRow & { who: number | string })[]): number {
  const all = new Map<string, Set<string>[]>();
  for (const c of claims) {
    const signs = [`artist ${c.who}`, ...(noVenue(c.venue) ? [] : [`venue ${fold(c.venue)}`]), ...c.pages.filter((p) => p.has).map((p) => `page ${p.url}`)];
    const there = all.get(eveningOf(c)) ?? [];
    const [same, others] = [there.filter((e) => signs.some((s) => e.has(s))), there.filter((e) => !signs.some((s) => e.has(s)))];
    all.set(eveningOf(c), [...others, new Set([...signs, ...same.flatMap((e) => [...e])])]);
  }
  return sum([...all.values()], (some) => some.length);
}

export function numbersOf(answers: AnswerRow[]): Numbers {
  const claims = answers.flatMap((a) => a.claims.map((c) => ({ ...c, who: whoOf(a) })));
  const of = (...verdicts: string[]) => claims.filter((c) => c.verdict !== null && verdicts.includes(c.verdict));
  const [heldBack, confirmed] = [of('held back'), of('confirmed')];
  const became = (fate: string) => {
    const some = confirmed.filter((c) => c.fate === fate);
    const isStored = (c: ClaimRow) => !c.dry && c.concertId !== null;
    return new Set(some.filter(isStored).map((c) => c.concertId)).size + evenings(some.filter((c) => !isStored(c)));
  };
  const lost = counted(of('held back', 'unopened', 'not there').map((c) => `${c.verdict}\n${c.why ?? ''}`));
  const seconds = answers.flatMap((a) => (a.seconds !== null && a.state !== 'FAILED' ? [a.seconds] : [])).sort((a, b) => a - b);
  const judged = (word: string) => new Set(claims.filter((c) => c.judged === word).map((c) => `${c.who} ${eveningOf(c)}`)).size;
  return {
    asked: answers.length,
    atOnce: answers.filter((a) => a.atOnce).length,
    answered: answers.filter((a) => a.state === 'ANSWERED' || a.state === 'CHECKED').length,
    failed: counted(answers.map((a) => (a.state === 'FAILED' ? a.failure ?? 'unknown' : null))),
    spent: sum(answers, (a) => a.price) / DOLLAR,
    guessed: answers.filter((a) => a.guessed).length,
    seconds: seconds[Math.floor(seconds.length / 2)] ?? null,
    named: claims.length,
    worthALook: claims.length - heldBack.length,
    opened: of('confirmed', 'not there').length,
    confirmed: confirmed.length,
    added: became('new'), joined: became('joined'), again: became('again'),
    rejected: confirmed.filter((c) => c.fate === 'rejected').length,
    waiting: confirmed.filter((c) => c.fate === null).length,
    dry: confirmed.some((c) => c.dry),
    lost: lost.map(([key, count]) => { const [at, why] = key.split('\n'); return { at, why, count }; }),
    known: sum(answers, (a) => a.known ?? 0),
    knownNamed: sum(answers, (a) => a.knownNamed ?? 0),
    knownConfirmed: sum(answers, (a) => a.knownSeen ?? 0),
    steady: steadyOf(answers),
    judged: { right: judged('right'), wrong: judged('wrong') },
  };
}

/** By country and day, as yardstick.ts: cities are spelled in many ways. */
function steadyOf(answers: AnswerRow[]): Numbers['steady'] {
  const steady = { had: 0, again: 0 };
  const last = new Map<number, AnswerRow>();
  for (const a of [...answers].sort((x, y) => x.askedAt - y.askedAt || x.id - y.id)) {
    if (a.artistId === null || a.state !== 'CHECKED') continue;
    const before = last.get(a.artistId);
    last.set(a.artistId, a);
    if (!before) continue;
    const had = before.claims.filter((c) => c.verdict === 'confirmed' && c.day !== null && c.day > a.askedAt);
    steady.had += had.length;
    steady.again += had.filter((c) => a.claims.some((n) => n.country === c.country && n.day === c.day)).length;
  }
  return steady;
}

/** One for each version of the question, the check and the model: which one is it, and its numbers. The newest first. */
export function byVersion(answers: AnswerRow[]): ({ question: number; check: number; model: string; since: number } & Numbers)[] {
  const versions = new Map<string, AnswerRow[]>();
  for (const a of answers) {
    const key = `${a.question}/${a.check} ${a.model}`;
    versions.set(key, [...versions.get(key) ?? [], a]);
  }
  return [...versions.values()].map((some) => ({ question: some[0].question, check: some[0].check, model: some[0].model, since: Math.min(...some.map((a) => a.askedAt)), ...numbersOf(some) }))
    .sort((a, b) => b.since - a.since);
}

export interface SiteNumbers {
  site: string;
  /** Pages that answers named, each once per answer. */
  pages: number;
  opened: number;
  /** They showed days: a program can read them. */
  readable: number;
  /** They had a concert that was looked for. */
  had: number;
  why: Count[];
}
export function bySite(answers: AnswerRow[]): SiteNumbers[] {
  const sites = new Map<string, Map<string, PageSeen>>();
  for (const a of answers) {
    for (const page of a.claims.flatMap((c) => c.pages)) {
      const pages = sites.get(page.site) ?? new Map<string, PageSeen>();
      sites.set(page.site, pages);
      const key = `${a.id} ${page.url}`;
      pages.set(key, { ...page, has: page.has || (pages.get(key)?.has ?? false) });
    }
  }
  return [...sites].map(([site, seen]) => {
    const pages = [...seen.values()];
    return {
      site, pages: pages.length, opened: pages.filter((p) => p.opened).length, readable: pages.filter((p) => p.days).length, had: pages.filter((p) => p.has).length,
      why: counted(pages.map((p) => (p.opened ? (p.days ? null : 'no days') : p.why ?? 'not opened'))),
    };
  }).sort((a, b) => b.pages - a.pages || (a.site < b.site ? -1 : 1));
}

/** One artist asked about with two versions of the question: concerts known, and how many of them were confirmed. */
export interface ArtistShares {
  known: number;
  before: number;
  after: number;
}
export interface Difference {
  artists: number;
  before: number;
  after: number;
  /** After minus before; and between what it lies in 95 of 100 cases. Does that include 0? Then it may be chance. */
  difference: number;
  from: number;
  to: number;
}
const RESAMPLES = 4000;

/**
 * Is one version of the question better than another? Each artist is compared with themselves: the dates of one tour are
 * found or lost together, and artists differ far more than versions do. The range comes from drawing the artists anew.
 */
export function compare(all: ArtistShares[]): Difference | null {
  const artists = all.filter((a) => a.known > 0);
  if (artists.length === 0) return null;
  const share = (some: ArtistShares[]) => { const known = sum(some, (a) => a.known); return { before: sum(some, (a) => a.before) / known, after: sum(some, (a) => a.after) / known }; };
  let seed = 1; // the same rows, the same range (mulberry32)
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const differences = Array.from({ length: RESAMPLES }, () => {
    const { before, after } = share(artists.map(() => artists[Math.floor(random() * artists.length)]));
    return after - before;
  }).sort((a, b) => a - b);
  const { before, after } = share(artists);
  return { artists: artists.length, before, after, difference: after - before, from: differences[Math.floor(RESAMPLES * 0.025)], to: differences[Math.ceil(RESAMPLES * 0.975) - 1] };
}
