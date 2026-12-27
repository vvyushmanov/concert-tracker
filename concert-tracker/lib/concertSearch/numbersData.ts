/** The rows behind the numbers of the search (#348, numbers.ts), and what the admin's page shows besides. No user is in them. Server only. */
import type { Prisma } from '@prisma/client';
import { DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { workerEnabled } from '@/lib/ingestSwitch';
import { runsHere } from '@/lib/jobRuns';
import type { SearchMetrics } from '@/lib/metricsText';
import { prisma } from '@/lib/prisma';
import { isListing } from '@/lib/sameShow';
import { monthStart, spentSince } from './budget';
import type { PageSeen } from './check';
import { whoIsDue } from './due';
import { DOLLAR } from './engine';
import { followedArtists, leftOutNow, namedOf } from './job';
import { bySite, byVersion, numbersOf, whoOf, type AnswerRow, type ClaimRow } from './numbers';
import { VERSION } from './question';
import { searchSettings } from './settings';

const CLAIM = { id: true, day: true, city: true, country: true, verdict: true, why: true, pages: true, fate: true, dry: true, concertId: true, judged: true, said: true } satisfies Prisma.SearchClaimSelect;
const ANSWER = {
  id: true, artistId: true, name: true, model: true, question: true, check: true, state: true, failure: true, askedAt: true, atOnce: true, seconds: true, price: true, guessed: true,
  known: true, knownNamed: true, knownSeen: true, claims: { select: CLAIM, orderBy: { id: 'asc' } },
} satisfies Prisma.SearchAnswerSelect;

const pagesOf = (json: string | null): PageSeen[] => (json ? JSON.parse(json) as PageSeen[] : []);

export async function answersBetween(from: number, to: number): Promise<AnswerRow[]> {
  const rows = await prisma.searchAnswer.findMany({ where: { askedAt: { gte: from, lt: to } }, orderBy: { id: 'asc' }, select: ANSWER });
  return rows.map((a) => ({ ...a, claims: a.claims.map(({ said, ...c }): ClaimRow => ({ ...c, venue: (JSON.parse(said) as { venue?: string | null }).venue ?? null, pages: pagesOf(c.pages) })) }));
}

/** `scope`: `at-once`, for somebody who waited (soon.ts); null, the others. */
const lastRun = (scope: string | null) => prisma.jobRun.findFirst({
  where: { job: 'search', scope }, orderBy: { id: 'desc' }, select: { outcome: true, startedAt: true, finishedAt: true, summary: true, error: true },
});

/** What it is set to, what it has spent and who waits. */
export async function searchState(now: number) {
  const [{ key, mode, month, newPerUser, perDay }, spent, last, lastAtOnce, artists] = await Promise.all([
    searchSettings(), spentSince(monthStart(now)), lastRun(null), lastRun('at-once'), followedArtists(now),
  ]);
  const { due, later } = whoIsDue(artists, { now, newPerUser });
  return {
    mode, hasKey: key !== null, storesHere: workerEnabled(), version: VERSION,
    month: { spent: spent / DOLLAR, most: month / DOLLAR }, perDay,
    artists: artists.length, due: due.length + later,
    isRunning: runsHere('search').some((r) => r.scope === undefined),
    last, lastAtOnce,
  };
}

/** A concert of an answer, with the pages it was looked for on. */
async function claimsWith(where: Prisma.SearchClaimWhereInput, take: number) {
  const rows = await prisma.searchClaim.findMany({ where, orderBy: { id: 'desc' }, take, include: { answer: { select: { name: true, askedAt: true } } } });
  return rows.map((c) => {
    const { venue, event, urls } = namedOf(c);
    return {
      id: c.id, artist: c.answer.name, askedAt: c.answer.askedAt, day: c.day, city: c.city, country: c.country, venue: venue ?? null, event: event ?? null,
      verdict: c.verdict, why: c.why, fate: c.fate, concertId: c.dry ? null : c.concertId, urls, pages: pagesOf(c.pages), evidence: c.evidence, judged: c.judged, judgedWhy: c.judgedWhy,
    };
  });
}
export type ClaimSeen = Awaited<ReturnType<typeof claimsWith>>[number];

const LOOK_BACK = 60 * DAY;
const TAKE_BACK = 14 * DAY;

/**
 * New concerts that only the search knows, for a person to look at: first those that one page alone has confirmed. Each
 * once, whichever of its answers has it (while nothing is stored, once for each artist), and none that somebody has
 * judged. Where another artist's answer about it was wrong, what is left isn't new, but has to be looked at, too. What is
 * stored is shown as its newest answer has it: the concert may have moved to another city since.
 */
export async function toLookAt(now: number, most: number): Promise<ClaimSeen[]> {
  const rows = await prisma.searchClaim.findMany({
    where: { verdict: 'confirmed', fate: { in: ['new', 'joined'] }, judged: null, day: { gt: serverToday(now) }, seenAt: { gt: now - LOOK_BACK } },
    orderBy: { id: 'desc' }, select: { id: true, fate: true, day: true, city: true, country: true, pages: true, dry: true, sourceId: true, answer: { select: { artistId: true, name: true } } },
  });
  const stored = await prisma.concertSource.findMany({
    where: { sourceId: { in: rows.flatMap((r) => (r.dry ? [] : r.sourceId ?? [])) } },
    select: { sourceId: true, goneAt: true, concertId: true, concert: { select: { sources: { select: { sourceId: true, wrongAt: true } } } } },
  });
  const sourceOf = new Map(stored.map((s) => [s.sourceId, s]));
  const newest = new Map<string, { id: number; judged: string | null; pages: string | null }>();
  for (const c of await prisma.searchClaim.findMany({
    where: { sourceId: { in: [...sourceOf.keys()] }, dry: false, verdict: 'confirmed' }, orderBy: { id: 'desc' }, select: { id: true, sourceId: true, judged: true, pages: true },
  })) if (!newest.has(c.sourceId!)) newest.set(c.sourceId!, c);
  const each = new Map<string, { id: number; confirming: number }>();
  for (const r of rows) {
    let shown: { id: number; pages: string | null } = r;
    let key = `${whoOf(r.answer)} ${r.day} ${r.country} ${r.city.toLowerCase()}`;
    let isLeft = false;
    if (!r.dry) {
      const source = r.sourceId === null ? undefined : sourceOf.get(r.sourceId);
      if (!source || source.goneAt !== null || source.concert.sources.some((s) => isListing(s.sourceId))) continue; // wrong, off its page, or the crawl has it by now
      key = `${source.concertId}`;
      isLeft = source.concert.sources.some((s) => s.wrongAt !== null);
      const last = newest.get(source.sourceId)!;
      if (last.judged !== null) continue;
      shown = last;
    }
    if (r.fate !== 'new' && !isLeft) continue;
    if (!each.has(key)) each.set(key, { id: shown.id, confirming: pagesOf(shown.pages).filter((p) => p.has).length });
  }
  const ids = [...each.values()].sort((a, b) => a.confirming - b.confirming || b.id - a.id).slice(0, most).map((r) => r.id);
  const claims = await claimsWith({ id: { in: ids } }, most);
  return ids.flatMap((id) => claims.find((c) => c.id === id) ?? []);
}

/** What somebody has judged lately, the last first, each once: a slip of the finger is taken back here. */
export async function judgedLately(now: number, most: number): Promise<ClaimSeen[]> {
  const rows = await prisma.searchClaim.findMany({
    where: { judged: { not: null }, judgedAt: { gt: now - TAKE_BACK } }, orderBy: [{ judgedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, day: true, city: true, country: true, answer: { select: { name: true } } },
  });
  const each = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.answer.name} ${r.day} ${r.country} ${r.city}`.toLowerCase();
    if (!each.has(key)) each.set(key, r.id);
  }
  const ids = [...each.values()].slice(0, most);
  const claims = await claimsWith({ id: { in: ids } }, most);
  return ids.flatMap((id) => claims.find((c) => c.id === id) ?? []);
}

export async function lastAnswers(most: number) {
  const answers = await prisma.searchAnswer.findMany({
    orderBy: { id: 'desc' }, take: most,
    select: { id: true, name: true, why: true, atOnce: true, state: true, failure: true, detail: true, askedAt: true, price: true, known: true, knownNamed: true },
  });
  const claims = await claimsWith({ answerId: { in: answers.map((a) => a.id) } }, 2000);
  const answerOf = new Map((await prisma.searchClaim.findMany({ where: { answerId: { in: answers.map((a) => a.id) } }, select: { id: true, answerId: true } })).map((c) => [c.id, c.answerId]));
  return answers.map((a) => ({ ...a, price: a.price / DOLLAR, claims: claims.filter((c) => answerOf.get(c.id) === a.id).reverse() }));
}

/** What a number stands for: the newest cases of each way a concert is lost. For whoever improves the search. */
async function examplesOf(answers: AnswerRow[], each: number) {
  const ids = new Map<string, number[]>();
  for (const c of answers.toReversed().flatMap((a) => a.claims)) {
    if (c.verdict === null || c.verdict === 'confirmed') continue;
    const key = `${c.verdict}: ${c.why}`;
    const some = ids.get(key) ?? [];
    if (some.length < each) ids.set(key, [...some, c.id]);
  }
  const claims = await claimsWith({ id: { in: [...ids.values()].flat() } }, 1000);
  return Object.fromEntries([...ids].map(([key, some]) => [key, claims.filter((c) => some.includes(c.id))]));
}

/** Concerts that the crawl knew and an answer didn't name: the newest. */
async function missedOf(from: number, to: number, most: number) {
  const rows = await prisma.searchAnswer.findMany({ where: { askedAt: { gte: from, lt: to }, missed: { not: null } }, orderBy: { id: 'desc' }, take: most, select: { name: true, askedAt: true, missed: true } });
  const ids = rows.flatMap((r) => r.missed!.split(',').map(Number));
  const concerts = new Map((await prisma.concert.findMany({
    where: { id: { in: ids } }, select: { id: true, eventName: true, dateStart: true, dateEnd: true, venue: true, eventUrl: true, cityMapping: { select: { originalCity: true } }, countryObj: { select: { code: true } } },
  })).map(({ cityMapping, countryObj, ...c }) => [c.id, { ...c, city: cityMapping.originalCity, country: countryObj.code }]));
  return rows.map((r) => ({ artist: r.name, askedAt: r.askedAt, concerts: r.missed!.split(',').map((id) => concerts.get(Number(id)) ?? { id: Number(id) }) }));
}

/** The few numbers that the monitoring reads each minute (lib/metricsText.ts): counted by the database. */
export async function searchMetrics(now: number): Promise<SearchMetrics> {
  const askedAt = { gte: now - 7 * DAY };
  const [{ mode, key, month }, spent, answers, against, claims] = await Promise.all([
    searchSettings(), spentSince(monthStart(now)),
    prisma.searchAnswer.groupBy({ by: ['state'], where: { askedAt }, _count: { _all: true } }),
    prisma.searchAnswer.aggregate({ where: { askedAt }, _sum: { known: true, knownNamed: true, knownSeen: true } }),
    prisma.searchClaim.groupBy({ by: ['verdict'], where: { answer: { askedAt } }, _count: { _all: true } }),
  ]);
  const inState = (...states: string[]) => answers.filter((a) => states.includes(a.state)).reduce((n, a) => n + a._count._all, 0);
  return {
    mode: key === null ? 'off' : mode, spent: spent / DOLLAR, most: month / DOLLAR,
    answered: inState('ANSWERED', 'CHECKED'), failed: inState('FAILED'),
    concerts: Object.fromEntries(claims.map((c) => [c.verdict ?? 'not checked', c._count._all])),
    known: against._sum.known ?? 0, knownNamed: against._sum.knownNamed ?? 0, knownSeen: against._sum.knownSeen ?? 0,
  };
}

/** All of it, for GET /api/ingest/search. */
export async function allNumbers(now: number, days: number, examples: number) {
  const from = now - days * DAY;
  const [answers, before, state, leftOut, judgedWrong, missed] = await Promise.all([
    answersBetween(from, now + 1), answersBetween(from - days * DAY, from), searchState(now), leftOutNow(now),
    claimsWith({ judged: 'wrong', answer: { askedAt: { gte: from } } }, 100), missedOf(from, now + 1, examples * 5),
  ]);
  return {
    now, days, state,
    numbers: numbersOf(answers), before: numbersOf(before), versions: byVersion(answers),
    crawled: { yes: numbersOf(answers.filter((a) => a.known !== null && a.known > 0)), no: numbersOf(answers.filter((a) => !a.known)) },
    sites: bySite(answers), leftOut,
    examples: { lost: await examplesOf(answers, examples), missed, judgedWrong },
  };
}
