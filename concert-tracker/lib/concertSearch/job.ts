/**
 * The concert search (#344): once a day the artists whose turn it is (due.ts) are asked about, one question each
 * (question.ts, engine.ts). Our own check opens the pages the answers name (check.ts), and what it has seen there is
 * stored, or only counted (store.ts). Every question and every concert of an answer has a row (SearchAnswer, SearchClaim), and each
 * step leaves its rows in a state the next run goes on from: what was paid for isn't lost with a restart.
 *
 * Off until an admin turns it on (settings.ts), and it never spends more than that allows (budget.ts).
 *
 * Server only.
 */
import type { Prisma, SearchAnswer, SearchClaim } from '@prisma/client';
import { concertDayKey, DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { cut } from '@/lib/cut';
import { artistOf, isFoundId } from '@/lib/ingest/evenings';
import { workerEnabled } from '@/lib/ingestSwitch';
import { jobTag, redact } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { findMbids } from '@/lib/metadata/mbids';
import { openPage } from '@/lib/pageCheck/openPage';
import { reader, type Reader } from '@/lib/pageCheck/verify';
import { withPlays } from '@/lib/plays';
import { prisma } from '@/lib/prisma';
import { clock } from '@/lib/providers/clock';
import { ProviderGuard } from '@/lib/providers/guard';
import { failed } from '@/lib/providers/lookup';
import { MUSICBRAINZ, profileOf } from '@/lib/providers/musicbrainz';
import { retryWrite } from '@/lib/retryWrite';
import { fold } from '@/lib/sameShow';
import { book, monthStart, spentSince, type NoMoney } from './budget';
import { CHECK_VERSION, checkOne, heldBack, isAskedFor, type PageSeen } from './check';
import { longerNamesOf, namesOfArtist, namesOfCity } from './claim';
import { claude } from './claude';
import { DEAD_AFTER_S, nextAfter, whoIsDue, type Due, type Followed } from './due';
import { DOLLAR, type Engine, type Failure } from './engine';
import { isUsual, VERSION, type Named } from './question';
import { profileRow } from './profile';
import { searchSettings } from './settings';
import { attemptsOf, sitesToLeaveOut } from './sites';
import { storeWaiting, tryWaiting, waiting } from './store';
import { measure } from './yardstick';

const DEADLINE_S = 3 * 3600;
/** Nobody new is asked after this: what has been answered is still to be checked and stored. */
const ASK_FOR_S = 2 * 3600;
const SIDE_BY_SIDE = 3;
/** So many questions in a row that came to nothing: it isn't the artists. */
export const TOO_MANY = 3;
/** A page that didn't open but may is tried in so many runs. */
const TRIES = 3;
/** Not in each of a few runs by hand: a page that is down for a minute would have used up its tries. */
const AGAIN_AFTER_S = 12 * 3600;
/** What was seen longer ago is looked at again before it is stored. */
const FRESH_S = 7 * DAY;
/** An answer's text and the words it cites are other people's: long enough to find out what went wrong. */
const KEEP_TEXT_S = 90 * DAY;
/** What the pages of a site were worth is read from the answers of these days: longer than a site is left out. */
const SITES_FOR_S = 90 * DAY;
const PROFILE_FOR_S = 90 * DAY;
/** Who has just followed somebody waits for the answer: longer than this the question doesn't wait for MusicBrainz. */
const LOOK_UP_MS = 15_000;
/** Questions under way have booked the rest of the money: most of it is back when they are answered. */
const REST_BOOKED_MS = 5000;
/** Countries far away in one question. */
const MOST_BEYOND = 40;

export const nowS = () => Math.floor(clock.now() / 1000);
const listOf = (codes: string): string[] => codes.split(',').filter(Boolean);

export interface Asking {
  engine: Engine;
  tag: string;
  signal?: AbortSignal;
  /** Opens a page: a test has its own. */
  open?: typeof openPage;
  /** Of MusicBrainz, one for the whole run: a pause of it holds for the search as for every job. */
  guard?: ProviderGuard;
}

// -- who ----------------------------------------------------------------------------

/** Every artist somebody follows, as due.ts wants to know them. `userId`: only of this one, as if nobody else followed them, and no `lostAt`. */
export async function followedArtists(now: number, userId?: number): Promise<Followed[]> {
  const today = serverToday(now);
  const theirs = userId === undefined ? {} : { artist: { userStats: { some: { userId } } } };
  const [follows, countries, searches, active, missed] = await Promise.all([
    prisma.userArtist.findMany({ where: { userId }, include: { artist: { select: { name: true } } } }),
    prisma.userActiveCountry.findMany({ where: { userId }, select: { userId: true, createdAt: true, country: { select: { code: true } } } }),
    prisma.artistSearch.findMany({ where: theirs }),
    prisma.artistConcert.findMany({ where: { ...theirs, concert: { dateEnd: { gte: today }, delistedAt: null } }, distinct: ['artistId'], select: { artistId: true } }),
    userId !== undefined ? [] : prisma.concertSource.findMany({
      where: { OR: [{ goneAt: { not: null } }, { missedAt: { not: null } }], wrongAt: null, concert: { dateStart: { gt: today } } },
      select: { sourceId: true, goneAt: true, missedAt: true, concert: { select: { artists: { where: { isPrimary: true }, select: { artistId: true } } } } },
    }),
  ]);
  const beyondOf = new Map<number, Map<string, number>>();
  for (const { userId: id, createdAt, country: { code } } of countries) if (!isUsual(code)) beyondOf.set(id, (beyondOf.get(id) ?? new Map()).set(code, createdAt));
  const lostAt = new Map<number, number>();
  for (const { sourceId, goneAt, missedAt, concert } of missed) {
    for (const id of isFoundId(sourceId) ? [artistOf(sourceId)] : concert.artists.map((a) => a.artistId)) lostAt.set(id, Math.max(lostAt.get(id) ?? 0, goneAt ?? 0, missedAt ?? 0));
  }
  const isActive = new Set(active.map((a) => a.artistId));
  const searchOf = new Map(searches.map((s) => [s.artistId, { ...s, beyond: listOf(s.beyond) }]));
  const artists = new Map<number, Followed>();
  for (const follow of follows) {
    const { artistId: id, createdAt: since, favorite: isFavorite, artist: { name } } = follow;
    const beyond = beyondOf.get(follow.userId);
    const artist = artists.get(id) ?? { id, name, followers: [], beyond: [], isActive: isActive.has(id), lostAt: lostAt.get(id) ?? null, search: searchOf.get(id) ?? null };
    artist.followers.push({ userId: follow.userId, since, beyond, isFavorite, plays: withPlays(follow).playcount12month });
    artist.beyond = [...new Set([...artist.beyond, ...beyond?.keys() ?? []])].sort();
    artists.set(id, artist);
  }
  // As many as fit into one question: the others must not make the artist due either
  for (const artist of artists.values()) artist.beyond.splice(MOST_BEYOND);
  return [...artists.values()];
}

/** Which one of that name, their other names, and their own site: MusicBrainz knows all that, for nothing. Without an answer the question does without. */
async function profile(id: number, { tag, signal, guard }: Asking): Promise<{ site: string | null; about: string | null; names: string[] }> {
  const { name, mbid, search } = await prisma.artist.findUniqueOrThrow({ where: { id }, select: { name: true, mbid: true, search: { select: { site: true, about: true, names: true, lookedUpAt: true } } } });
  const isKnown = !mbid || (search?.lookedUpAt && search.lookedUpAt > nowS() - PROFILE_FOR_S);
  let row: { site: string | null; about: string | null; names: string | null } | null = search;
  if (!isKnown && !await guard?.blocked(signal)) {
    const found = await profileOf(mbid, { tag, signal });
    await guard?.record(found, signal);
    if (!failed(found)) {
      const fresh = profileRow(found.kind === 'found' ? found.value : null, name, nowS());
      await retryWrite(() => prisma.artistSearch.updateMany({ where: { artistId: id }, data: fresh }));
      row = fresh;
    }
  }
  return { site: row?.site ?? null, about: row?.about ?? null, names: row?.names ? JSON.parse(row.names) : [] };
}

/** Who MusicBrainz says they are: for an artist that came with a follow just now, before the metadata job gets to them. */
async function lookUpMbid(id: number, { tag, signal, guard }: Asking): Promise<void> {
  if (!guard) return;
  const enough = AbortSignal.any([AbortSignal.timeout(LOOK_UP_MS), ...(signal ? [signal] : [])]);
  try {
    await findMbids({ artists: { id }, tag, signal: enough, musicbrainz: guard, guards: new Set([guard]), unsaved: 0, progress() {} });
  } catch (e) {
    signal?.throwIfAborted();
    if (!enough.aborted) throw e;
  }
}

// -- asking -------------------------------------------------------------------------

type Asked = { id: number; failure?: Failure; detail?: string };

/** Asks about one artist and writes down what comes back. Null: another process has just asked. `userId`: at once, for this user. */
export async function askAbout({ artist, why, userId }: Due, leftOut: string[], asking: Asking): Promise<Asked | NoMoney | null> {
  const { engine, signal } = asking;
  const { beyond } = artist;
  await retryWrite(() => prisma.artistSearch.createMany({ data: [{ artistId: artist.id, nextAt: 0 }], skipDuplicates: true }));
  const crawled = await prisma.concertSource.count({ where: { sourceId: { startsWith: 'cm:' }, concert: { artists: { some: { artistId: artist.id } } } } }) > 0;
  if (userId !== undefined) await lookUpMbid(artist.id, asking);
  const { site, about, names } = await profile(artist.id, asking);
  const failures = artist.search?.failures ?? 0;
  let askedAt = nowS();
  /** Whoever took it back while this waited (for MusicBrainz, or for money) has nothing asked for them. */
  const isStillWanted = async (tx: Prisma.TransactionClient) => {
    if (await tx.userArtist.count({ where: { artistId: artist.id, userId } }) === 0) return false;
    const missing = beyond.filter((country) => !artist.search?.beyond.includes(country));
    return userId === undefined || why !== 'country' || await tx.userActiveCountry.count({ where: { userId, country: { code: { in: missing } } } }) > 0;
  };
  const booked = () => book(engine.highestPrice, askedAt, async (tx) => {
    if (!await isStillWanted(tx)) return null;
    const { count } = await tx.artistSearch.updateMany({
      where: { artistId: artist.id, askedAt: artist.search?.askedAt ?? null },
      data: { askedAt, nextAt: nextAfter(askedAt, { failures: failures + 1, isActive: artist.isActive }) },
    });
    if (count === 0) return null;
    return (await tx.searchAnswer.create({ data: {
      artistId: artist.id, name: artist.name, engine: engine.name, model: engine.model, question: VERSION, check: CHECK_VERSION, why,
      beyond: beyond.join(','), crawled, leftOut: leftOut.length, atOnce: userId !== undefined, userId, askedAt, price: engine.highestPrice,
    }, select: { id: true } })).id;
  }, userId);
  let id = await booked();
  // Not for ever: one that nobody waits for any more counts as spent (budget.ts)
  while (id === 'the rest is booked') {
    await clock.sleep(REST_BOOKED_MS, signal);
    askedAt = nowS();
    id = await booked();
  }
  if (typeof id !== 'number') return id;

  const answer = await engine.ask({ artist: artist.name, names, about: about ?? undefined, site: site ?? undefined, beyond, today: serverToday(askedAt) }, { leftOut, signal });
  const seconds = Math.max(0, nowS() - askedAt);
  const text = answer.text ?? null;
  return retryWrite(() => prisma.$transaction(async (tx) => {
    const ours = { id, state: 'ASKED' as const };
    if (answer.kind === 'failed') {
      const { failure, detail, bill } = answer;
      const { count } = await tx.searchAnswer.updateMany({ where: ours, data: { state: 'FAILED', failure, detail: cut(redact(detail), 500), text, seconds, ...bill } });
      // Turned away before it began: that says nothing about the artist, who is next again
      const isFree = failure === 'busy' || failure === 'key';
      const asBefore = { nextAt: artist.search?.nextAt ?? 0, askedAt: artist.search?.askedAt ?? null };
      if (count > 0) await tx.artistSearch.updateMany({ where: { artistId: artist.id }, data: isFree ? asBefore : { failures: { increment: 1 } } });
      return { id, failure, detail };
    }
    const { count } = await tx.searchAnswer.updateMany({ where: ours, data: { state: 'ANSWERED', text, seconds, ...answer.bill } });
    if (count === 0) return { id };
    await tx.searchClaim.createMany({ data: answer.named.map((n) => rowOf(id, n)) });
    await tx.artistSearch.updateMany({ where: { artistId: artist.id }, data: { answeredAt: askedAt, failures: 0, beyond: beyond.join(','), nextAt: nextAfter(askedAt, { isActive: artist.isActive || answer.named.length > 0 }) } });
    return { id };
  }));
}

type SaidOfClaim = Pick<Named, 'venue' | 'event' | 'from' | 'to' | 'with' | 'urls'>;
function rowOf(answerId: number, { day, city, country, status, byOthers, evidence, venue, event, from, to, with: others, urls }: Named) {
  return { answerId, day, city, country, status, byOthers, evidence: evidence || null, said: JSON.stringify({ venue, event, from, to, with: others, urls } satisfies SaidOfClaim) };
}
export const namedOf = (c: SearchClaim): Named =>
  ({ ...JSON.parse(c.said) as SaidOfClaim, day: c.day, city: c.city, country: c.country, status: c.status as Named['status'], byOthers: c.byOthers, evidence: c.evidence ?? '' });

// -- checking -----------------------------------------------------------------------

/** Opens the pages of these concerts of one answer. */
async function checkClaims(answer: Pick<SearchAnswer, 'artistId' | 'name' | 'beyond'>, claims: SearchClaim[], read: Reader, signal?: AbortSignal): Promise<void> {
  const today = serverToday(nowS());
  const beyond = listOf(answer.beyond);
  const names = answer.artistId === null ? [] : await namesOfArtist(answer.artistId);
  let longerNames: string[] | undefined;
  for (const claim of claims) {
    signal?.throwIfAborted();
    const named = namedOf(claim);
    const why = heldBack(named, { today, beyond });
    if (why) {
      await prisma.searchClaim.update({ where: { id: claim.id }, data: { verdict: 'held back', why, again: false } });
      continue;
    }
    const cities = await namesOfCity(named.country!, named.city);
    if (await isJudgedWrong(answer.artistId, named, cities)) {
      await prisma.searchClaim.update({ where: { id: claim.id }, data: { verdict: 'held back', why: 'judged wrong', again: false } });
      continue;
    }
    longerNames ??= await longerNamesOf([answer.name, ...names]);
    const { pages, confirmed, ...checked } = await checkOne({ ...named, day: named.day! }, { artist: answer.name, names, longerNames, cities }, read);
    signal?.throwIfAborted(); // a page that didn't open because of that says nothing
    await prisma.searchClaim.update({ where: { id: claim.id }, data: {
      ...checked, why: checked.why && cut(checked.why, 100), tries: { increment: 1 }, seenAt: nowS(), pages: JSON.stringify(pages), confirmed: confirmed && JSON.stringify(confirmed),
    } });
  }
}

/** An admin has said that there is no such concert (judge.ts): its page still has it, and would convince the check again. */
async function isJudgedWrong(artistId: number | null, { day, country }: Named, cities: string[]): Promise<boolean> {
  if (artistId === null) return false;
  const wrong = await prisma.searchClaim.findMany({ where: { judged: 'wrong', day, country, answer: { artistId } }, select: { city: true } });
  return wrong.some((w) => cities.some((city) => fold(city) === fold(w.city)));
}

/** Checks what isn't checked of an answer, and holds it against what the crawl has. */
export async function checkAnswer(id: number, { open, signal }: Pick<Asking, 'open' | 'signal'>): Promise<void> {
  const answer = await prisma.searchAnswer.findUniqueOrThrow({ where: { id }, include: { claims: { where: { verdict: null }, orderBy: { id: 'asc' } } } });
  await checkClaims(answer, answer.claims, reader(signal, open), signal);
  const claims = await prisma.searchClaim.findMany({ where: { answerId: id, status: 'on', byOthers: false, day: { not: null } } });
  const beyond = listOf(answer.beyond);
  const known = answer.artistId === null ? [] : await prisma.concert.findMany({
    where: { dateStart: { gt: serverToday(answer.askedAt) }, delistedAt: null, artists: { some: { artistId: answer.artistId } }, sources: { some: { sourceId: { startsWith: 'cm:' }, goneAt: null } } },
    select: { id: true, dateStart: true, dateEnd: true, countryObj: { select: { code: true } } },
  });
  const measured = measure(
    known.filter((c) => isAskedFor(c.countryObj.code, beyond)).map((c) => ({ id: c.id, country: c.countryObj.code, from: c.dateStart, to: Math.max(c.dateStart, c.dateEnd ?? 0) })),
    claims.map((c) => { const { from, to } = namedOf(c); return { country: c.country, from: from ?? c.day!, to: to ?? c.day!, isConfirmed: c.verdict === 'confirmed' }; }),
  );
  await prisma.searchAnswer.updateMany({ where: { id, state: 'ANSWERED' }, data: { state: 'CHECKED', known: measured.known, knownNamed: measured.named, knownSeen: measured.confirmed, missed: measured.missed.join(',') || null } });
}

/** Claims of several answers, each answer's pages once. */
async function checkAgain(claims: (SearchClaim & { answer: SearchAnswer })[], { open, signal }: Asking): Promise<void> {
  const answers = new Map(claims.map((c) => [c.answerId, c.answer]));
  await each([...answers.values()], (answer) => checkClaims(answer, claims.filter((c) => c.answerId === answer.id), reader(signal, open), signal));
}

async function each<T>(items: T[], work: (item: T) => Promise<unknown>): Promise<void> {
  const queue = items.values();
  await Promise.all(Array.from({ length: SIDE_BY_SIDE }, async () => { for (const item of queue) await work(item); }));
}

// -- a run --------------------------------------------------------------------------

/** Questions whose process is gone. What they cost nobody knows: the highest price stays. */
export async function sweep(now: number): Promise<number> {
  const dead = await prisma.searchAnswer.findMany({ where: { state: 'ASKED', askedAt: { lt: now - DEAD_AFTER_S } }, select: { id: true, artistId: true } });
  for (const { id, artistId } of dead) {
    await retryWrite(() => prisma.$transaction(async (tx) => {
      const { count } = await tx.searchAnswer.updateMany({ where: { id, state: 'ASKED' }, data: { state: 'FAILED', failure: 'interrupted' } });
      if (count > 0 && artistId !== null) await tx.artistSearch.updateMany({ where: { artistId }, data: { failures: { increment: 1 } } });
    }));
  }
  return dead.length;
}

/** The sites that no question is to use now. */
export async function leftOutNow(now: number): Promise<string[]> {
  const rows = await prisma.searchClaim.findMany({ where: { pages: { not: null }, answer: { askedAt: { gt: now - SITES_FOR_S } } }, select: { answerId: true, pages: true, answer: { select: { askedAt: true } } } });
  return sitesToLeaveOut(attemptsOf(rows.map((r) => ({ answerId: r.answerId, at: r.answer.askedAt, pages: JSON.parse(r.pages!) as PageSeen[] }))), now);
}

export interface SearchReport {
  asked: number;
  answered: number;
  /** 'error': not the engine's fault, but ours. */
  failed: { artist: string; failure: Failure | 'error'; detail: string }[];
  /** Due, and not asked in this run. */
  left: number;
  /** Why it stopped asking before everybody was asked. `isWrong`: a person has to look at it. */
  stopped: { why: string; isWrong: boolean } | null;
  handed: number;
  tried: number;
}

/** `most`: so many questions at most; `mayStore`: false: nobody would take what is to be stored. */
export async function searchNow(given: Omit<Asking, 'guard'>, { most = Infinity, mayStore = workerEnabled() }: { most?: number; mayStore?: boolean } = {}): Promise<SearchReport> {
  const { signal, tag } = given;
  const asking: Asking = { ...given, guard: await ProviderGuard.load(MUSICBRAINZ, 'MusicBrainz', tag) };
  const started = nowS();
  const report: SearchReport = { asked: 0, answered: 0, failed: [], left: 0, stopped: null, handed: 0, tried: 0 };
  /** One artist that goes wrong mustn't end it for the others. */
  const failed = (artist: string, e: unknown) => {
    signal?.throwIfAborted();
    console.error(`${tag} ${artist}:`, e);
    report.failed.push({ artist, failure: 'error', detail: e instanceof Error ? e.message.trim().split('\n').pop()! : String(e) });
  };
  const stop = (why: string, isWrong = true) => { report.stopped ??= { why, isWrong }; };
  await sweep(started);
  // What the last run has left. One asked at once may be at its check this very moment (soon.ts)
  await each(await prisma.searchAnswer.findMany({ where: { state: 'ANSWERED', OR: [{ atOnce: false }, { askedAt: { lt: started - DEAD_AFTER_S } }] }, select: { id: true, name: true } }), async ({ id, name }) => {
    await checkAnswer(id, asking).catch((e) => failed(name, e));
  });
  const stillAhead = { day: { gt: serverToday(started) }, answer: { state: 'CHECKED' as const } };
  await checkAgain(await prisma.searchClaim.findMany({ where: { ...stillAhead, verdict: 'unopened', again: true, tries: { lt: TRIES }, seenAt: { lt: started - AGAIN_AFTER_S } }, include: { answer: true } }), asking);

  const { newPerUser } = await searchSettings();
  const { due, later } = whoIsDue(await followedArtists(started), { now: started, newPerUser });
  const leftOut = await leftOutNow(started);
  let inARow = 0;
  await each(due.slice(0, most), async (next) => {
    const { name } = next.artist;
    signal?.throwIfAborted();
    if (nowS() - started > ASK_FOR_S) stop('the time is up');
    if (report.stopped) return;
    try {
      const asked = await askAbout(next, leftOut, asking);
      if (asked === null) return;
      if (typeof asked === 'string') return stop(asked, asked === 'the month is used up');
      report.asked++;
      if (asked.failure) {
        const detail = redact(asked.detail ?? '');
        console.warn(`${tag} ${name}: ${asked.failure}, ${detail}`);
        report.failed.push({ artist: name, failure: asked.failure, detail });
        if (asked.failure === 'key') stop('the key was refused');
        else if (++inARow >= TOO_MANY) stop(`${TOO_MANY} questions in a row failed`);
        return;
      }
      inARow = 0;
      report.answered++;
      await checkAnswer(asked.id, asking);
    } catch (e) {
      failed(name, e);
      if (++inARow >= TOO_MANY) stop(`${TOO_MANY} questions in a row failed`);
    }
  });
  report.left = later + due.length - report.asked;

  // All at once: each batch starts the quarter of an hour that the message about new concerts waits for (lib/jobSchedule.ts)
  const { mode } = await searchSettings();
  if (mode === 'store' && mayStore) {
    const old = await prisma.searchClaim.findMany({ where: { ...waiting(nowS()), seenAt: { lt: nowS() - FRESH_S } }, include: { answer: true } });
    await checkAgain(old, asking);
    report.handed = await storeWaiting(nowS(), tag);
  } else if (mode !== 'off') report.tried = await tryWaiting(nowS(), tag, signal);

  const old = nowS() - KEEP_TEXT_S;
  await prisma.searchAnswer.updateMany({ where: { askedAt: { lt: old }, text: { not: null } }, data: { text: null } });
  await prisma.searchClaim.updateMany({ where: { answer: { askedAt: { lt: old } }, evidence: { not: null } }, data: { evidence: null } });
  return report;
}

export const dollars = (price: number) => `$${(price / DOLLAR).toFixed(2)}`;

async function run(engine: Engine, tag: string, signal: AbortSignal, most?: number): Promise<RunResult> {
  const started = nowS();
  const mayStore = workerEnabled();
  const report = await searchNow({ engine, tag, signal }, { most, mayStore });
  const ours = { askedAt: { gte: started }, atOnce: false };
  const [{ _sum: { price: spent } }, month, claims] = await Promise.all([
    prisma.searchAnswer.aggregate({ where: ours, _sum: { price: true } }), spentSince(monthStart(started)),
    prisma.searchClaim.groupBy({ by: ['verdict'], where: { answer: ours }, _count: { _all: true } }),
  ]);
  const count = (verdict?: string) => claims.filter((c) => !verdict || c.verdict === verdict).reduce((sum, c) => sum + c._count._all, 0);
  const { mode } = await searchSettings();
  const stored = report.handed > 0 ? `, ${report.handed} handed to the writer` : report.tried > 0 ? `, ${report.tried} tried without storing${mode === 'store' && !mayStore ? ' (the ingest worker is off)' : ''}` : '';
  return {
    outcome: report.stopped?.isWrong ? 'PARTIAL' : 'DONE',
    summary: `${report.answered} of ${report.asked} questions answered: ${count()} concerts named, ${count('confirmed')} seen on their pages${stored}; ${dollars(spent ?? 0)}, this month ${dollars(month)}`
      + `${report.left > 0 ? `; ${report.left} artists wait${report.stopped ? `, ${report.stopped.why}` : ''}` : ''}`,
    error: [report.stopped?.isWrong && `Stopped: ${report.stopped.why}.`, ...report.failed.slice(0, 3).map((f) => `${f.artist}: ${f.failure}, ${f.detail}`)].filter(Boolean).join(' ') || null,
  };
}

/** Null: it is off, or a run is at it already. `most`: an admin has asked for so many questions. */
async function start(startedBy: 'schedule' | 'user', most?: number): Promise<RunResult | null> {
  const { key, mode } = await searchSettings();
  if (!key || mode === 'off') return null;
  const tag = jobTag('search');
  return runTask({ job: 'search', startedBy, deadlineS: DEADLINE_S, tag }, (signal) => run(claude(key), tag, signal, most));
}
export const searchDaily = (): Promise<RunResult | null> => start('schedule');
export const searchByHand = (most: number): Promise<RunResult | null> => start('user', most);
