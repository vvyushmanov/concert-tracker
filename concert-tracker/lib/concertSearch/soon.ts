/**
 * The concert search for somebody who waits for it (#350): whom they have just followed and whose concerts in a country they
 * have just added are asked about at once, not in the daily run (job.ts), and the page says so meanwhile.
 *
 * There is no queue to keep: who is due says the database (soonDue() in due.ts), so nothing is lost with a restart, and a
 * second user who follows the same artist waits for the same answer. How much one user may bring, and how much of the month
 * goes here: budget.ts. Only where what is found becomes concerts (`store`, with the ingest worker on): with `keep` nobody
 * would see anything of it.
 *
 * Server only.
 */
import { setTimeout as wait } from 'node:timers/promises';
import { serverToday } from '@/lib/concertDates';
import { workerEnabled } from '@/lib/ingestSwitch';
import { jobTag, redact } from '@/lib/jobLog';
import { runsHere, runTask, type RunResult } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { ProviderGuard } from '@/lib/providers/guard';
import { MUSICBRAINZ } from '@/lib/providers/musicbrainz';
import { allowanceOf, monthStart, noMoneyFor } from './budget';
import { claude, HIGHEST } from './claude';
import { DEAD_AFTER_S, isKnown, soonDue, type Due } from './due';
import { askAbout, checkAnswer, dollars, followedArtists, leftOutNow, nowS, sweep, TOO_MANY, type Asking } from './job';
import { isOnAtOnce as isOn, searchSettings } from './settings';
import { storeWaiting, waiting } from './store';

const DAY = 24 * 3600;
const SCOPE = 'at-once';
const DEADLINE_S = 3 * 3600;
/** Nobody new is asked after this: the next run goes on. */
const ASK_FOR_S = 2 * 3600;
/** An answer takes half a minute, a new user brings a hundred artists: some 10 minutes. Two runs side by side are still far below the API's limits. */
const SIDE_BY_SIDE = 5;
/** After a run that found the API busy, and after one that a person has to look at. */
const PAUSE_S = { PARTIAL: 5 * 60, FAILED: 3600 };
/** What wasn't asked at once is named on the pages for so long: the daily run has asked by then, or the money is gone. */
const NAMED_FOR = 14 * DAY;

/** The last run went wrong, and it isn't tried again yet. */
async function isPaused(): Promise<boolean> {
  const last = await prisma.jobRun.findFirst({ where: { job: 'search', scope: SCOPE, outcome: { not: 'RUNNING' } }, orderBy: { id: 'desc' }, select: { outcome: true, finishedAt: true } });
  const pause = PAUSE_S[last?.outcome as keyof typeof PAUSE_S] ?? 0;
  return last?.finishedAt != null && last.finishedAt + pause > Date.now() / 1000;
}

/** The end of a run is written down just after it, and says whether to pause: a follow at that moment must not begin another one. False: it still isn't, the database is away. */
async function lastIsWritten(): Promise<boolean> {
  const isOpen = () => runsHere('search').some((r) => r.scope === SCOPE);
  for (let i = 0; i < 40 && isOpen(); i++) await wait(50);
  return !isOpen();
}

/** Whom to ask about now, the next one first. `price`: the highest a question can have. */
async function queue(now: number, price: number): Promise<(Due & { userId: number })[]> {
  const isNew = { createdAt: { gt: now - DAY } };
  const [follows, countries] = await Promise.all([
    prisma.userArtist.findMany({ where: isNew, distinct: ['userId'], select: { userId: true } }), prisma.userActiveCountry.findMany({ where: isNew, distinct: ['userId'], select: { userId: true } }),
  ]);
  const users = [...new Set([...follows, ...countries].map((r) => r.userId))];
  if (users.length === 0) return [];
  const settings = await searchSettings();
  const noMoney = await noMoneyFor(price, now, true, settings);
  if (noMoney && noMoney !== 'the rest is booked') return [];
  return soonDue(await followedArtists(now), { now, allowance: await allowanceOf(users, now, settings) });
}

/** Answers at once that were paid for, and whose run was cut off before their concerts were stored. */
async function leftovers(now: number): Promise<{ id: number; name: string }[]> {
  const { answer: checked, ...claim } = waiting(now);
  return prisma.searchAnswer.findMany({
    where: { atOnce: true, askedAt: { gt: now - DAY }, OR: [{ state: 'ANSWERED' }, { ...checked, claims: { some: claim } }] }, orderBy: { id: 'asc' }, select: { id: true, name: true },
  });
}

// -- a run --------------------------------------------------------------------------

export interface SoonReport {
  asked: number;
  answered: number;
  failed: { artist: string; detail: string }[];
  handed: number;
  /** Something of ours went wrong. */
  isBroken: boolean;
  /** Why it ended before everybody was asked; `outcome`: how long it pauses. */
  stopped: { why: string; outcome: 'DONE' | 'PARTIAL' | 'FAILED' } | null;
}

/** Asks until nobody is due. `woken`: resolves when somebody new may be. */
export async function searchAtOnce(given: Omit<Asking, 'guard'>, woken: () => Promise<void> = () => new Promise(() => {})): Promise<SoonReport> {
  const { tag, signal } = given;
  const asking: Asking = { ...given, guard: await ProviderGuard.load(MUSICBRAINZ, 'MusicBrainz', tag) };
  const started = nowS();
  const report: SoonReport = { asked: 0, answered: 0, failed: [], handed: 0, isBroken: false, stopped: null };
  const stop = (why: string, outcome: 'DONE' | 'PARTIAL' | 'FAILED') => { report.stopped ??= { why, outcome }; };
  let inARow = 0;
  const failed = (artist: string, detail: string) => {
    console.warn(`${tag} ${artist}: ${detail}`);
    report.failed.push({ artist, detail });
    if (++inARow >= TOO_MANY) stop(`${TOO_MANY} questions in a row failed`, 'FAILED');
  };
  const store = async (id: number) => {
    await checkAnswer(id, asking);
    if ((await searchSettings()).mode !== 'store') return;
    const handed = await storeWaiting(nowS(), tag, id); // before the sum is read: five do this at the same time
    report.handed += handed;
  };
  const ask = async (next: Due) => {
    const asked = await askAbout(next, leftOut, asking);
    if (asked === null || asked === 'the user has had theirs') return;
    if (typeof asked === 'string') return stop(asked, 'DONE');
    report.asked++;
    if (!asked.failure) {
      inARow = 0;
      report.answered++;
      return store(asked.id);
    }
    if (asked.failure === 'busy') stop('the API is busy', 'PARTIAL');
    if (asked.failure === 'key') stop('the key was refused', 'FAILED');
    failed(next.artist.name, `${asked.failure}, ${redact(asked.detail ?? '')}`);
  };
  /** One artist that goes wrong mustn't end it for the others. */
  const safely = (artist: string, work: Promise<void>) => work.catch((e) => {
    signal?.throwIfAborted();
    console.error(`${tag} ${artist}:`, e);
    report.isBroken = true;
    failed(artist, e instanceof Error ? e.message.trim().split('\n').pop()! : String(e));
  });

  await sweep(started);
  for (const { id, name } of await leftovers(started)) await safely(name, store(id));
  const leftOut = await leftOutNow(started);
  const tried = new Set<number>();
  const busy = new Set<Promise<void>>();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const wake = woken(); // before looking: who comes while it looks isn't missed
      if (nowS() - started > ASK_FOR_S) stop('the time is up', 'DONE');
      const due = report.stopped || busy.size >= SIDE_BY_SIDE ? [] : (await queue(nowS(), asking.engine.highestPrice)).filter((d) => !tried.has(d.artist.id));
      for (const next of due.slice(0, SIDE_BY_SIDE - busy.size)) {
        tried.add(next.artist.id); // once in a run, whatever comes of it
        const work: Promise<void> = safely(next.artist.name, ask(next)).finally(() => busy.delete(work));
        busy.add(work);
      }
      if (busy.size === 0) return report;
      await Promise.race([...busy, wake]);
    }
  } finally {
    await Promise.allSettled(busy);
  }
}

async function run(asking: Omit<Asking, 'guard'>, woken: () => Promise<void>): Promise<RunResult> {
  const started = nowS();
  const { asked, answered, failed, handed, isBroken, stopped } = await searchAtOnce(asking, woken);
  const [{ _sum: { price } }, month] = await Promise.all([{ askedAt: { gte: started }, atOnce: true }, { askedAt: { gte: monthStart(started) } }]
    .map((where) => prisma.searchAnswer.aggregate({ where, _sum: { price: true } }))) as [{ _sum: { price: number | null } }, { _sum: { price: number | null } }];
  return {
    outcome: stopped?.outcome ?? (isBroken && answered === 0 ? 'PARTIAL' : 'DONE'), // not the same again every minute
    summary: `${answered} of ${asked} questions answered, ${handed} concerts handed to the writer; ${dollars(price ?? 0)}, this month ${dollars(month._sum.price ?? 0)}`,
    error: [stopped && `Stopped: ${stopped.why}.`, ...failed.slice(0, 3).map((f) => `${f.artist}: ${f.detail}`)].filter(Boolean).join(' ') || null,
  };
}

/** On globalThis: the routes and the start-up hook are separate bundles, each with its own copy of this module. */
const state = ((globalThis as { __searchSoon?: { isRunning: boolean; again: boolean; wake: (() => void) | null } }).__searchSoon ??= { isRunning: false, again: false, wake: null });
const woken = () => new Promise<void>((resolve) => { state.wake = resolve; });

/** Somebody may be due: after a follow or a new country, and once a minute (lib/jobSchedule.ts). In the background, and never rejects. */
export async function searchSoon(asking?: Partial<Omit<Asking, 'tag' | 'guard' | 'signal'>>): Promise<void> {
  if (!workerEnabled()) return;
  state.again = true;
  state.wake?.();
  if (state.isRunning) return;
  state.isRunning = true;
  try {
    while (state.again) {
      state.again = false;
      if (!await lastIsWritten()) return; // the look in a minute goes on
      const settings = await searchSettings();
      if (!isOn(settings) || await isPaused()) return;
      const { engine = claude(settings.key!), open } = asking ?? {};
      if ((await leftovers(nowS())).length === 0 && (await queue(nowS(), engine.highestPrice)).length === 0) continue;
      const tag = jobTag('search', SCOPE);
      await runTask({ job: 'search', scope: SCOPE, startedBy: 'user', deadlineS: DEADLINE_S, tag }, (signal) => run({ engine, open, tag, signal }, woken));
    }
  } catch (e) {
    console.error('[job=search] could not look for who is due at once, the next try is in a minute:', e);
  } finally {
    state.isRunning = false;
  }
}

// -- what the pages say -------------------------------------------------------------

export interface Looking {
  /** Whose concerts are looked for right now, or in the next minutes. */
  looking: { id: number; name: string }[];
  /** Theirs come with the daily search. */
  later: { id: number; name: string }[];
  /** The money is used up: it goes on then. */
  until: number | null;
}

/** What the search still owes this user: for artists they followed, or a country they added, lately. Null: it doesn't run here. */
export async function lookingFor(userId: number): Promise<Looking | null> {
  const settings = await searchSettings();
  const now = nowS();
  const nobody = { looking: [], later: [], until: null };
  const isNew = { userId, createdAt: { gt: now - NAMED_FOR } };
  if (await prisma.userArtist.count({ where: isNew }) + await prisma.userActiveCountry.count({ where: isNew }) === 0) return isOn(settings) ? nobody : null;

  const artists = await followedArtists(now, userId);
  const answers = await prisma.searchAnswer.findMany({
    where: {
      atOnce: true, artist: { userStats: { some: { userId } } },
      // Once it is answered it isn't lost: the check may take long, the writer may have a crawl to store first, and what a restart cut off is taken up again (leftovers())
      OR: [{ state: 'ASKED', askedAt: { gt: now - DEAD_AFTER_S } }, { state: { in: ['ANSWERED', 'CHECKED'] }, askedAt: { gt: now - (isOn(settings) ? DAY : DEAD_AFTER_S) } }],
    },
    select: { artistId: true, state: true, claims: { where: { verdict: 'confirmed', day: { gt: serverToday(now) } }, select: { batchId: true, fate: true, judged: true } } },
  });
  const batches = answers.flatMap((a) => a.claims.flatMap((c) => c.batchId ?? []));
  const queued = new Set((await prisma.ingestBatch.findMany({ where: { batchId: { in: batches }, status: { in: ['PENDING', 'PROCESSING'] } }, select: { batchId: true } })).map((b) => b.batchId));
  // Asked, or answered and not on the pages yet
  const underWay = new Set(answers.filter((a) => a.state !== 'CHECKED' || a.claims.some((c) => (c.batchId === null ? c.fate === null && c.judged !== 'wrong' : queued.has(c.batchId)))).map((a) => a.artistId));
  const looking = artists.filter((a) => underWay.has(a.id));
  if (!isOn(settings)) return looking.length > 0 ? { ...nobody, looking: looking.map(named) } : null;

  const noMoney = await noMoneyFor(HIGHEST, now, true, settings);
  const runs = workerEnabled() && (!noMoney || noMoney === 'the rest is booked') && !(await isPaused());
  if (runs) looking.push(...soonDue(artists, { now, allowance: await allowanceOf([userId], now, settings), choosing: 0 }).map((d) => d.artist).filter((a) => !underWay.has(a.id)));
  const isLooking = new Set(looking.map((a) => a.id));
  const later = artists.filter(({ id, search, followers: [{ since, beyond = new Map<string, number>() }], beyond: asked }) => {
    if (isLooking.has(id)) return false;
    const missing = [...beyond].filter(([country]) => asked.includes(country) && !search?.beyond.includes(country)).map(([, at]) => Math.max(at, since));
    return Math.max(isKnown(search, now) ? 0 : since, ...missing) > now - NAMED_FOR;
  });
  return { looking: looking.map(named), later: later.map(named), until: noMoney === 'the month is used up' && later.length > 0 ? monthStart(now, 1) : null };
}
const named = ({ id, name }: { id: number; name: string }) => ({ id, name });

/** For a page: it is there without it, too. */
export const lookingForSafely = (userId: number): Promise<Looking | null> => lookingFor(userId).catch((e) => (console.error('[job=search] who is looked for:', e), null));
