/**
 * What the search has found and our check has seen → concerts (#344), through the ingest queue like the crawl's pages, so
 * one writer writes them all (lib/ingest/found.ts). Which of them became what says SearchClaim.
 *
 * Or only as if ('keep'): the same writer, in a transaction that is taken back. Then the numbers say what storing would
 * have done, and nobody sees a concert of it. Server only.
 */
import { betweenBatches, kickWorker } from '@/app/api/ingest/worker';
import { DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { pageFacts, SEARCH_BATCH } from '@/lib/crawlCoverage';
import { cut } from '@/lib/cut';
import { writeRecord } from '@/lib/ingest/concert';
import { fitted, problemOf, type FoundRecord } from '@/lib/ingest/record';
import { TRANSACTION, type Fate } from '@/lib/ingest/retell';
import { prisma } from '@/lib/prisma';
import { clock } from '@/lib/providers/clock';
import { retryWrite } from '@/lib/retryWrite';
import { isAskedFor, recordOf, type Placed, type Seen } from './check';

/** Records in one batch: as many as a page of the crawl has. */
const PAGE = 25;
/** Who followed the artist within a week after one answer hears of what the next one brings; and a day for one that comes late. */
const ROUND = 8 * DAY;

/** Seen by our check, still to come, and not handed to the writer yet, however long ago that was. What was only tried waits, too; what an admin has found to be wrong doesn't. */
export const waiting = (now: number) => ({
  verdict: 'confirmed', batchId: null, day: { gt: serverToday(now) },
  answer: { state: 'CHECKED' as const }, // all of it: its concerts say of each other what else is on that day
  AND: [{ OR: [{ fate: null }, { dry: true }] }, { OR: [{ judged: null }, { judged: 'right' }] }],
});

interface Ready {
  id: number;
  record: FoundRecord;
  seenAt: number;
}

/** The records of one answer. What the writer wouldn't take is marked, not handed on. */
async function recordsOf(answerId: number, ids: number[], now: number, tag: string): Promise<Ready[]> {
  const answer = await prisma.searchAnswer.findUniqueOrThrow({ where: { id: answerId }, include: { claims: { where: { verdict: 'confirmed' }, orderBy: { id: 'asc' } } } });
  const placed = answer.claims.map((c): Placed & { id: number; seenAt: number } => ({ id: c.id, city: c.city, country: c.country!, seen: JSON.parse(c.confirmed!) as Seen, seenAt: c.seenAt! }));
  const [{ _min: { storedAt: first } }, before] = await Promise.all([
    prisma.searchClaim.aggregate({ _min: { storedAt: true } }),
    answer.artistId === null ? [] : prisma.searchAnswer.findMany({
      where: { artistId: answer.artistId, id: { not: answerId }, askedAt: { lt: answer.askedAt }, state: { in: ['ANSWERED', 'CHECKED'] } }, orderBy: { askedAt: 'desc' }, select: { askedAt: true, beyond: true },
    }),
  ]);
  const ready: Ready[] = [];
  for (const claim of placed.filter((p) => ids.includes(p.id))) {
    // Since when somebody must have waited for it to be news: the answer before didn't have it, or nobody had asked
    const last = before.find((b) => isAskedFor(claim.country, b.beyond.split(',')))?.askedAt;
    const since = Math.max(first ?? now, last === undefined ? 0 : last + ROUND);
    // Asked at once: whoever has just followed the artist, or added a country, finds it on their page, and needs no message
    const record = recordOf(claim, answer.name, placed.filter((p) => p !== claim), answer.atOnce ? Math.min(since, answer.askedAt - DAY) : since);
    const problem = problemOf(record);
    if (problem) {
      console.warn(`${tag} not to be stored, claim ${claim.id}: ${problem}`);
      await prisma.searchClaim.updateMany({ where: { id: claim.id }, data: { fate: 'rejected', why: cut(problem, 100) } });
    } else ready.push({ id: claim.id, record, seenAt: claim.seenAt });
  }
  return ready;
}

/** Hands everything that waits to the ingest worker, or only that of one answer → how many concerts. */
export async function storeWaiting(now: number, tag: string, answer?: number): Promise<number> {
  const all = await prisma.searchClaim.findMany({ where: { ...waiting(now), answerId: answer }, select: { id: true, answerId: true }, orderBy: { id: 'asc' } });
  let stored = 0;
  for (const answerId of new Set(all.map((c) => c.answerId))) {
    const ready = await recordsOf(answerId, all.filter((c) => c.answerId === answerId).map((c) => c.id), now, tag);
    for (let i = 0; i < ready.length; i += PAGE) {
      const some = ready.slice(i, i + PAGE);
      const records = some.map((r) => r.record);
      const batchId = `${SEARCH_BATCH}${answerId}-${some[0].id}`;
      const isOurs = await retryWrite(() => prisma.$transaction(async (tx) => {
        const free = { id: { in: some.map((r) => r.id) }, batchId: null };
        if (await tx.searchClaim.count({ where: free }) < some.length) return false;
        // What a run without storing has said of them is no longer what happens
        await tx.searchClaim.updateMany({ where: free, data: { batchId, dry: false, fate: null, changed: null, concertId: null, sourceId: null } });
        await tx.ingestBatch.create({ data: {
          batchId, status: 'PENDING', received: records.length, source: cut(`search: ${records[0].artist}`, 255), payload: JSON.stringify(records),
          ...pageFacts(records), createdAt: Math.floor(clock.now() / 1000), observedAt: Math.min(...some.map((r) => r.seenAt)),
        } });
        return true;
      }));
      if (isOurs) stored += some.length;
      else console.warn(`${tag} the concerts of answer ${answerId} were taken by another run`);
    }
  }
  if (stored > 0) kickWorker();
  return stored;
}

class TakenBack extends Error {
  constructor(readonly fate: Fate) { super('taken back'); }
}
/** Pages of a crawl that come meanwhile wait for so many of them at most. */
const DRY_AT_ONCE = 25;
const BUSY_MS = 5000;
const BUSY_TRIES = 60;

/** The same, taken back. → how many. Those that a long crawl leaves no gap for wait for the next run. */
export async function tryWaiting(now: number, tag: string, signal?: AbortSignal): Promise<number> {
  const all = await prisma.searchClaim.findMany({ where: { ...waiting(now), fate: null }, select: { id: true, answerId: true }, orderBy: { id: 'asc' } });
  const ready: Ready[] = [];
  for (const answerId of new Set(all.map((c) => c.answerId))) ready.push(...await recordsOf(answerId, all.filter((c) => c.answerId === answerId).map((c) => c.id), now, tag));
  let tried = 0;
  for (let i = 0; i < ready.length; i += DRY_AT_ONCE) {
    const work = async () => {
      for (const { id, record, seenAt } of ready.slice(i, i + DRY_AT_ONCE)) {
        signal?.throwIfAborted();
        await tryOne(id, record, seenAt, tag);
        tried++;
      }
    };
    for (let attempt = 1; !(await betweenBatches(work)); attempt++) {
      if (attempt >= BUSY_TRIES) {
        console.warn(`${tag} the writer is busy: ${ready.length - tried} concerts are tried another time`);
        return tried;
      }
      await clock.sleep(BUSY_MS, signal);
    }
  }
  return tried;
}

async function tryOne(id: number, record: FoundRecord, seenAt: number, tag: string): Promise<void> {
  try {
    await retryWrite(() => prisma.$transaction(async (tx) => {
      throw new TakenBack((await writeRecord(tx, fitted(record).record, seenAt)).fate!);
    }, TRANSACTION));
  } catch (e) {
    if (!(e instanceof TakenBack)) {
      console.error(`${tag} claim ${id} couldn't be stored:`, e);
      return void await prisma.searchClaim.updateMany({ where: { id }, data: { fate: 'rejected', dry: true, why: cut(e instanceof Error ? e.message.trim().split('\n').pop()! : String(e), 100) } });
    }
    const { fate, concertId, sourceId, changed } = e.fate;
    // A new concert is gone again, and its number with it
    await prisma.searchClaim.updateMany({ where: { id, batchId: null }, data: { fate, dry: true, changed: changed.join(',').slice(0, 255) || null, ...(fate !== 'new' && { concertId, sourceId }) } });
  }
}
