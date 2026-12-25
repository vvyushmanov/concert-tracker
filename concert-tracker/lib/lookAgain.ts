/**
 * What a search has found, looked for again on the pages that named it (#349): the concerts of each artist once a week,
 * spread over the days, each page once. It asks nobody and costs nothing: that an answer leaves a concert out says
 * nothing (lib/ingest/found.ts), that its own pages do says that it may be off.
 *
 *  - It is there: the source was seen today.
 *  - It isn't, on a page that opens: the second time in a row it is gone. At once when the page says cancelled.
 *  - It isn't, but may be somewhere else on the site: the page was taken down, or has no dates at all any more, or none of
 *    three or more concerts of the artist is found; or on another of its pages that doesn't open now. Then it takes three
 *    weeks, in which a search can find the new page.
 *  - It isn't, but the page has the artist in the same house on one other day: it moved. If that day is stored, too,
 *    lib/duplicates.ts makes one of the two.
 *  - No page opens: that says nothing.
 *
 * Here only the sources are marked. What it means for the concerts, and who is told, says lib/delisted.ts.
 *
 * Server only.
 */
import type { ConcertSource } from '@prisma/client';
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey, serverToday } from '@/lib/concertDates';
import { longerNamesOf, namesOfArtist, namesOfCity } from '@/lib/concertSearch/claim';
import { resolveCountry } from '@/lib/countryNames';
import { artistOf, FOUND, foundBy, placeOf, showsBetween } from '@/lib/ingest/evenings';
import { nothingYet, retell, retellAll, TRANSACTION } from '@/lib/ingest/retell';
import { readSaid, saidBy } from '@/lib/ingest/said';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { otherDays, type Claim } from '@/lib/pageCheck/check';
import { openPage, type Opened } from '@/lib/pageCheck/openPage';
import type { Page } from '@/lib/pageCheck/page';
import { isTakenDown, MOST_PAGES, reader, verify, type Reader } from '@/lib/pageCheck/verify';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import type { Found } from '@/lib/sameEvening';
import { seenAt } from '@/lib/standing';

const DEADLINE_S = 3600;
const WEEK = 7 * DAY;
/** The runs of two weeks don't begin at the same second. */
const ALMOST_A_WEEK = 6 * DAY;
/** What may only have moved to another page is gone after this. So is what was held back. */
const LONG = 20 * DAY;
/** With so many and more concerts it isn't chance that none is found. */
const WHOLE_TOUR = 3;
/** In one run the concerts of more artists than this, and than a fifth of those looked at, aren't gone: the check is broken. */
const MOST_ARTISTS_AT_ONCE = 5;
/** So many artists in a run at least; else a fifth of all: they come round in a week, also after some days without a run. */
const ARTISTS_A_RUN = 20;
const AT_ONCE = 4;
/** A festival has no more days. */
const MOST_DAYS = 10;

type Row = ConcertSource & { from: number; to: number };
type Finding = { kind: 'there' | 'cancelled' | 'missing' | 'elsewhere' } | { kind: 'moved'; to: string } | { kind: 'unopened'; why: string };

const checkedAt = (r: Row): number => Math.max(r.lastSeenAt, r.lookedAt ?? 0);
const pagesOf = (r: Row): string[] => [...new Set([r.eventUrl, ...JSON.parse(r.pages ?? '[]') as string[]])].slice(0, MOST_PAGES);

/** What searches have found that is still to come, by artist. Not of today and tomorrow: a page may take a date down early. */
async function toCome(now: number): Promise<Map<number, Row[]>> {
  const after = serverToday(now) + DAY;
  const rows = await prisma.concertSource.findMany({
    where: { sourceId: { startsWith: FOUND }, wrongAt: null, concert: { dateEnd: { gt: after - 90 * DAY } } }, // on another day than the concert shows, perhaps
    orderBy: { sourceId: 'asc' },
  });
  const byArtist = new Map<number, Row[]>();
  for (const row of rows) {
    const record = readSaid(row.said);
    if (!record) continue;
    const { dateStart: from, dateEnd } = saidBy(record);
    if (from <= after) continue;
    const id = artistOf(row.sourceId);
    byArtist.set(id, [...(byArtist.get(id) ?? []), { ...row, from, to: dateEnd ?? from }]);
  }
  return byArtist;
}

/** Is it on one of its pages? A band's own day at a festival is one of the festival's. */
async function find(claim: Claim, row: Row, read: Reader): Promise<Finding> {
  let isCancelled = false;
  let unopened: string | undefined;
  for (let day = row.from; day <= row.to && day < row.from + MOST_DAYS * DAY; day += DAY) {
    const verdict = await verify({ ...claim, day: concertDayKey(day) }, pagesOf(row), read);
    if (verdict.kind === 'confirmed') return { kind: 'there' };
    if (verdict.kind === 'unopened') unopened = verdict.why; // perhaps one of several pages
    else isCancelled ||= verdict.missing === 'cancelled';
  }
  if (isCancelled) return { kind: 'cancelled' };
  const pages = await Promise.all(pagesOf(row).map(read));
  const opened = pages.filter((p): p is Page => !('kind' in p));
  if (opened.length === 0 && !pages.every((p) => 'kind' in p && isTakenDown(p))) return { kind: 'unopened', why: unopened ?? 'no page' };
  return { kind: unopened === undefined && opened.some((p) => p.days.length > 0) ? 'missing' : 'elsewhere' };
}

/**
 * The one other day its pages have it on. Not one that was known beside this one, or came with the same answer: that is
 * a second show. Nor one on which they play somewhere else: a page that names the month only once ("April / 2 – Glasgow /
 * 7 – Munich") is easily read wrongly.
 */
async function newDay(claim: Claim, row: Row, found: Found, read: Reader, now: number): Promise<string | null> {
  if (row.from !== row.to) return null;
  const pages = (await Promise.all(pagesOf(row).map(read))).filter((p): p is Page => !('kind' in p));
  const days = new Set(pages.flatMap((page) => otherDays(claim, page, concertDayKey(serverToday(now)))));
  const [day] = days;
  if (days.size !== 1) return null;
  const start = parseDayKey(day)!;
  const there = { ...found, start, end: start };
  const artistId = artistOf(row.sourceId);
  const id = placeOf(there, artistId, (await showsBetween(prisma, found.countryId, there)).filter((s) => s.id !== row.concertId));
  const elsewhere = { dateStart: start, dateEnd: start, id: { notIn: [row.concertId, id ?? row.concertId] }, artists: { some: { artistId } } };
  if (await prisma.concert.findFirst({ where: elsewhere, select: { id: true } })) return null;
  const other = id === null ? null : await prisma.concert.findUnique({ where: { id }, select: { createdAt: true, sources: { select: { firstSeenAt: true } } } });
  const since = other && Math.min(...other.sources.map((s) => s.firstSeenAt ?? other.createdAt));
  return since !== null && since <= seenAt(row) + DAY ? null : day;
}

interface Looked {
  row: Row;
  finding: Finding;
  artist: string;
}

/** Looks for the concerts of one artist that are due. `all`: also those that aren't. */
async function lookFor(artistId: number, all: Row[], now: number, open: typeof openPage, signal?: AbortSignal): Promise<Looked[]> {
  const read = reader(signal, open);
  const looked: Looked[] = [];
  let names: string[] | undefined;
  let longerNames: string[] | undefined;
  for (const row of all.filter((r) => checkedAt(r) <= now - ALMOST_A_WEEK)) {
    signal?.throwIfAborted();
    const found = await foundBy(prisma, row);
    if (!found) continue;
    const { artist } = found;
    names ??= await namesOfArtist(artistId);
    longerNames ??= await longerNamesOf([artist, ...names]);
    const { city, country, city_on_pages: onPages = [] } = readSaid(row.said)!;
    const cities = [...found.cityNames, ...await namesOfCity(resolveCountry(country)?.code ?? country, city), onPages].flat();
    const claim: Claim = { artist, day: concertDayKey(row.from), cities, venue: found.venue || undefined, names, longerNames };
    let finding = await find(claim, row, read);
    // The second time in a row, or the page says so: where is it now?
    if (finding.kind === 'cancelled' || (['missing', 'elsewhere'].includes(finding.kind) && row.missedAt !== null)) {
      const to = await newDay(claim, row, found, read, now);
      if (to) finding = { kind: 'moved', to };
    }
    looked.push({ row, finding, artist });
  }
  const isThere = (r: Row) => {
    const finding = looked.find((l) => l.row === r)?.finding.kind;
    return finding ? finding === 'there' || finding === 'moved' : r.goneAt === null && seenAt(r) > now - WEEK;
  };
  if (all.length >= WHOLE_TOUR && !all.some(isThere)) for (const l of looked) if (l.finding.kind === 'missing') l.finding = { kind: 'elsewhere' };
  return looked;
}

/** Has it been missed for long enough? */
function isOver({ row: { missedAt }, finding: { kind } }: Looked, now: number): boolean {
  if (kind === 'cancelled') return true;
  return missedAt !== null && ((kind === 'missing' && now - missedAt >= ALMOST_A_WEEK) || (kind === 'elsewhere' && now - missedAt >= LONG));
}

/** The source says the new day, and its concert what its sources say. */
const move = (row: Row, to: string, at: number): Promise<string[]> => retryWrite(() => prisma.$transaction(async (tx) => {
  const { count } = await tx.concertSource.updateMany({
    where: { sourceId: row.sourceId, lastSeenAt: row.lastSeenAt, wrongAt: null }, // else a search has just found it, or an admin has said it is wrong, and knows better
    data: { said: JSON.stringify({ ...readSaid(row.said)!, date_start: to, date_end: null }), lookedAt: at, listedAt: at, missedAt: null, goneAt: null },
  });
  const done = nothingYet();
  if (count > 0) await retell(tx, row.concertId, done);
  return done.log;
}, TRANSACTION));

const mark = ({ sourceId, lastSeenAt }: Row, data: Partial<ConcertSource>) => retryWrite(() => prisma.concertSource.updateMany({ where: { sourceId, lastSeenAt, wrongAt: null }, data }));

export interface LookReport {
  artists: number;
  looked: Looked[];
  /** Of `looked`: those that are gone now. */
  gone: Looked[];
  /** Of too many artists at once: these were not marked. */
  held: number;
  /** Artists whose turn it is, for the next run. */
  left: number;
  failed: string[];
}

/** `open`: the tests have pages of their own. */
export async function lookAtFound(now: number, tag: string, signal?: AbortSignal, open = openPage): Promise<LookReport> {
  const began = Date.now();
  /** When something is written: a run takes a while, and lib/delisted.ts asks what has changed since its own last one. */
  const clock = () => now + Math.floor((Date.now() - began) / 1000);
  const all = await toCome(now);
  const waiting = [...all].map(([id, rows]) => ({ id, rows, since: Math.min(...rows.map(checkedAt)) })).filter((a) => a.since <= now - WEEK).sort((a, b) => a.since - b.since || a.id - b.id);
  const due = waiting.slice(0, Math.max(ARTISTS_A_RUN, Math.ceil(all.size / 5)));
  const report: LookReport = { artists: due.length, looked: [], gone: [], held: 0, left: waiting.length - due.length, failed: [] };
  const over: Looked[] = [];
  const queue = [...due];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        const looked = await lookFor(next.id, next.rows, now, open, signal);
        const back: number[] = [];
        for (const l of looked) {
          const { row, finding } = l;
          if (finding.kind === 'moved') {
            for (const line of await move(row, finding.to, clock())) console.log(`${tag} ${line}`);
          } else if (finding.kind === 'there') {
            await mark(row, { lookedAt: now, listedAt: clock(), missedAt: null, goneAt: null });
            if (row.goneAt !== null) back.push(row.concertId);
          } else if (finding.kind === 'unopened') {
            await mark(row, { lookedAt: now });
          } else if (row.goneAt === null && isOver(l, now)) {
            over.push(l); // written at the end: a run that is stopped before leaves it due
          } else await mark(row, { lookedAt: now, missedAt: row.missedAt ?? now });
        }
        await retellAll(back, tag);
        report.looked.push(...looked);
      } catch (e) {
        signal?.throwIfAborted();
        report.failed.push(`artist ${next.id}: ${e instanceof Error ? e.message : e}`);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));

  const recent = over.filter(({ row }) => (row.missedAt ?? now) > now - LONG);
  const isHeld = new Set(recent.map((l) => artistOf(l.row.sourceId))).size > Math.max(MOST_ARTISTS_AT_ONCE, due.length / 5);
  const at = clock(); // the same for all: lib/tell.ts takes those of the last moment together
  for (const l of over) {
    const wait = isHeld && recent.includes(l);
    await mark(l.row, { lookedAt: now, missedAt: l.row.missedAt ?? now, ...(!wait && { goneAt: at }) });
    if (wait) report.held++;
    else report.gone.push(l);
  }
  await retellAll(report.gone.map((l) => l.row.concertId), tag);
  return report;
}

/** null: a run is at it already. */
export function lookAgain(): Promise<RunResult | null> {
  const tag = jobTag('look-again');
  return runTask({ job: 'look-again', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, async (signal) => {
    const { artists, looked, gone, held, left, failed } = await lookAtFound(Math.floor(Date.now() / 1000), tag, signal);
    const line = ({ row, artist }: Looked) => `${artist} on ${concertDayKey(row.from)} (concert ${row.concertId}, ${row.eventUrl})`;
    const count = (...kinds: Finding['kind'][]) => looked.filter((l) => kinds.includes(l.finding.kind)).length;
    for (const l of gone) console.log(`${tag} gone from its pages: ${line(l)}`);
    for (const l of looked) {
      if (l.finding.kind === 'moved') console.log(`${tag} moved to ${l.finding.to}: ${line(l)}`);
      if (l.finding.kind === 'unopened') console.log(`${tag} not opened, ${l.finding.why}: ${line(l)}`);
    }
    if (looked.length === 0 && failed.length === 0) return { outcome: 'DONE', summary: 'nothing to look for' };
    const errors = [
      held > 0 && `${held} concerts vanished from their pages at once; not marked. Is the check of pages broken?`,
      failed.length > 0 && `${failed.length} artists failed: ${failed.slice(0, 3).join('; ')}`,
    ].filter(Boolean);
    return {
      outcome: failed.length > 0 ? 'PARTIAL' : 'DONE',
      summary: `${looked.length} concerts of ${artists} artists: ${count('there')} there, ${count('moved')} moved, ${count('missing', 'elsewhere', 'cancelled')} not found (${gone.length} newly gone), `
        + `${count('unopened')} on pages that don't open${left > 0 ? `; ${left} artists wait for the next run` : ''}`,
      error: errors.join(' ') || null,
    };
  });
}
