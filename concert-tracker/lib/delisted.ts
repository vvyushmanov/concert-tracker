/**
 * Concerts that vanished (#92): probably cancelled or moved.
 *
 * First each listing by itself. The verdict is worked out from two facts each time, never
 * counted up: when it was last on a crawled page (ConcertSource), and how far each crawl
 * since then looked (IngestBatch, lib/crawlCoverage.ts). So running it twice, or in the
 * middle of a crawl, changes nothing. What a search has found is looked for by
 * lib/lookAgain.ts.
 *
 * Then the concerts, from what all their sources say (lib/standing.ts, #349): one that a
 * single source has dropped is still on. This is the only place that marks a stored concert,
 * and that tells its users.
 */
import { format } from 'date-fns';
import { NotificationType } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { retellAll } from '@/lib/ingest/retell';
import { readSaid } from '@/lib/ingest/said';
import { retryWrite } from '@/lib/retryWrite';
import { concertDay, parseDayKey, serverToday } from '@/lib/concertDates';
import { artistsLabel } from '@/lib/concertRow';
import { coverageOf, isMissing, parsePageBatchId, type Coverage } from '@/lib/crawlCoverage';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { trimNotifications } from '@/lib/notifications';
import { FOUND } from '@/lib/ingest/evenings';
import { isListing } from '@/lib/sameShow';
import { seenAt, standingOf } from '@/lib/standing';
import { telegramAt } from '@/lib/trips/tell';
import { listed } from '@/lib/trips/view';

const DAY = 24 * 3600;
/** How far back crawls count. The worker deletes finished batches after as long. */
const LOOK_BACK_SECONDS = 30 * DAY;
/** More newly gone at once than this, and than a tenth of the country, is a broken page or parser. */
const MAX_NEW_AT_ONCE = 10;
/** ...but not for this long: what stays away longer is gone. */
const HOLD_SECONDS = 14 * DAY;
/** It takes a second. */
const DEADLINE_S = 5 * 60;

export interface DelistedReport {
  country: string;
  upcoming: number;
  /** The newest crawl looked at concerts before this (unix seconds; Infinity: all of them). null: there was none. */
  until: number | null;
  /** The concerts marked now, and those that lost their mark (`→ <id>`: listed under another number). */
  gone: string[];
  back: string[];
  /** Not found, but the same show is there under another number: `<concert> → <id>`. */
  relisted: string[];
  /** The crawls miss too many at once: these were left as they are. */
  held: number;
}

const isoDay = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

/** Every crawl of the look-back period, by country code. */
export async function crawlsByCountry(now: number): Promise<Map<string, Coverage[]>> {
  // DONE and PARTIAL: every listing on that page has its listedAt. No `listings`: one of
  // them could not be told apart (pageFacts), so the page counts as lost.
  const batches = await prisma.ingestBatch.findMany({
    where: { status: { in: ['DONE', 'PARTIAL'] }, listings: { gt: 0 }, createdAt: { gte: now - LOOK_BACK_SECONDS } },
    select: { batchId: true, createdAt: true, listings: true, firstDay: true },
  });
  const pages = batches.flatMap((b) => {
    const id = parsePageBatchId(b.batchId);
    return id ? [{ ...id, seenAt: b.createdAt, listings: b.listings ?? 0, firstDay: b.firstDay }] : [];
  });
  const byCountry = new Map<string, Coverage[]>();
  for (const c of coverageOf(pages)) byCountry.set(c.country, [...(byCountry.get(c.country) ?? []), c]);
  return byCountry;
}

async function upcomingConcerts(code: string, now: number, crawls: Coverage[]) {
  const today = serverToday(now);
  const rows = await prisma.concert.findMany({
    where: { countryObj: { code }, dateStart: { gte: today }, sources: { some: {} } },
    select: {
      id: true, eventName: true, dateStart: true, cityMappingId: true, delistedAt: true, performers: true,
      cityMapping: { select: { cityNormalizedId: true, originalCity: true } },
      sources: { select: { sourceId: true, lastSeenAt: true, listedAt: true, goneAt: true, said: true } },
    },
  });
  return rows.map(({ sources: stored, performers: json, cityMapping, ...c }) => {
    const performers = JSON.parse(json) as string[];
    const sources = stored.map(({ said, ...s }) => {
      if (!isListing(s.sourceId)) return { ...s, news: null };
      const day = parseDayKey(readSaid(said)?.date_start ?? '') ?? c.dateStart; // of two listings one may be late with a new day
      const isGone = s.goneAt === null && day >= today && isMissing(crawls, { dateStart: day, lastSeenAt: seenAt(s) });
      const isBack = s.goneAt !== null && seenAt(s) > s.goneAt; // seen by a release that doesn't know the column
      return { ...s, goneAt: isGone ? now : isBack ? null : s.goneAt, news: isGone ? 'gone' as const : isBack ? 'back' as const : null };
    });
    const listings = sources.filter((s) => isListing(s.sourceId));
    return {
      ...c,
      /** As this run finds them; `news`: what isn't written down yet. */
      sources,
      /** The crawls have just lost the last of its listings: when they had it last. */
      droppedSince: listings.some((l) => l.news === 'gone') && listings.every((l) => l.goneAt !== null) ? Math.max(...listings.map(seenAt)) : null,
      standing: standingOf(sources, now),
      name: c.eventName || artistsLabel(performers), // the source may give none
      lastSeenAt: Math.max(...sources.map(seenAt)),
      city: cityMapping.originalCity,
      place: `${c.dateStart} ${cityMapping.cityNormalizedId}`,
      performers: new Set(performers.map((p) => p.trim().toLowerCase())),
    };
  });
}

type Upcoming = Awaited<ReturnType<typeof upcomingConcerts>>[number];

/**
 * Set or clear the mark, and tell everyone who saved one of the concerts. `relistedAs`:
 * the concert that is on instead, by the id of the one it replaces. The news is about
 * that one: the old one still has the venue and the link of the listing that is gone.
 * Who has it in a trip to come (#220) is told where it is missing, and in Telegram, too.
 */
async function setDelisted(
  concerts: Upcoming[], delistedAt: number | null, now: number, relistedAs = new Map<number, Upcoming>(),
): Promise<void> {
  if (concerts.length === 0) return;
  const byId = new Map(concerts.map((c) => [c.id, c]));
  const saved = await prisma.userConcert.findMany({
    where: { concertId: { in: [...byId.keys()] }, status: { not: 'NONE' } },
    select: { userId: true, concertId: true },
  });
  const trips = await prisma.trip.findMany({
    where: { deletedAt: null, remindGone: true, dayBack: { gte: serverToday(now) }, concerts: { some: { concertId: { in: [...byId.keys()] } } } },
    select: { id: true, userId: true, name: true, concerts: { where: { concertId: { in: [...byId.keys()] } }, select: { concertId: true } } },
    orderBy: [{ dayOut: 'asc' }, { id: 'asc' }],
  });
  const tripsOf = (userId: number, concertId: number) => trips.filter((t) => t.userId === userId && t.concerts.some((c) => c.concertId === concertId));
  for (const t of trips) for (const { concertId } of t.concerts) if (!saved.some((s) => s.userId === t.userId && s.concertId === concertId)) saved.push({ userId: t.userId, concertId });
  const telegram = new Map<number, number | null>();
  for (const { userId } of trips) telegram.set(userId, await telegramAt(userId, now));
  const message = (c: Upcoming, its: string[]) => {
    const what = `${c.name}, ${c.city}, ${format(concertDay(c.dateStart), 'd MMM yyyy')}`;
    const where = its.length > 0 ? ` It is in your ${its.length === 1 ? 'trip' : 'trips'} ${listed(its.map((name) => `“${name}”`))}.` : '';
    return delistedAt === null
      ? `Listed again: ${what}.${where} Check the venue and time, they may have changed.`
      : `No longer listed: ${what}.${where} It may be cancelled or moved: check with the venue or ticket shop before you book or travel.`;
  };
  // Together: a mark nobody was told about would never be announced later
  await prisma.$transaction([
    prisma.concert.updateMany({ where: { id: { in: [...byId.keys()] } }, data: { delistedAt } }),
    prisma.notification.createMany({
      data: saved.map(({ userId, concertId }) => {
        const c = relistedAs.get(concertId) ?? byId.get(concertId)!;
        const its = tripsOf(userId, concertId);
        return {
          userId, concertId: c.id, createdAt: now, message: message(c, its.map((t) => t.name)),
          tripId: its[0]?.id ?? null, telegramAt: its.length > 0 ? telegram.get(userId) : null,
          type: delistedAt === null ? NotificationType.CONCERT_BACK : NotificationType.CONCERT_GONE,
        };
      }),
    }),
    // The message says when and where it is now: then it isn't told again as moved (lib/trips/reminders.ts)
    ...(delistedAt === null ? concerts.map((c) => prisma.tripConcert.updateMany({
      where: { concertId: c.id, tripId: { in: trips.map((t) => t.id) } }, data: { knownDay: c.dateStart, knownCityId: c.cityMappingId },
    })) : []),
  ]);
  for (const userId of new Set(saved.map((s) => s.userId))) await trimNotifications(userId);
}

/** What the crawls have found out about each listing by itself: one of two may be gone while the concert is on. Nobody is told. */
async function markListings(concerts: Upcoming[], now: number): Promise<void> {
  const changed = concerts.flatMap((c) => c.sources.flatMap((s) => (s.news ? [{ ...s, concertId: c.id }] : [])));
  for (const [news, goneAt] of [['gone', now], ['back', null]] as const) {
    const ids = changed.filter((l) => l.news === news).map((l) => l.sourceId);
    if (ids.length > 0) await retryWrite(() => prisma.concertSource.updateMany({ where: { sourceId: { in: ids } }, data: { goneAt } }));
  }
  // Another source leads now, or the listing again
  await retellAll(changed.map((l) => l.concertId), '[delisted]');
}

/** Mark the upcoming concerts that no source has any more; clear those that one has again. */
export async function updateDelisted(now: number = Math.floor(Date.now() / 1000), signal?: AbortSignal): Promise<DelistedReport[]> {
  const reports: DelistedReport[] = [];
  const crawlsOf = await crawlsByCountry(now);
  const countries = await prisma.country.findMany({ where: { concerts: { some: { dateStart: { gte: serverToday(now) } } } }, select: { code: true }, orderBy: { code: 'asc' } });
  for (const { code: country } of countries) {
    signal?.throwIfAborted();
    const crawls = crawlsOf.get(country) ?? [];
    const concerts = await upcomingConcerts(country, now, crawls);
    const byPlace = new Map<string, Upcoming[]>();
    for (const c of concerts) byPlace.set(c.place, [...(byPlace.get(c.place) ?? []), c]);
    // A site posts a show again under a new number. Ingest recognises that when days,
    // city and headliner are the same (lib/sameShow.ts). Here a wrong guess merges
    // nothing, so the same day, city and an artist in common are enough: it is on.
    const newerListing = (c: Upcoming) => byPlace.get(c.place)?.find((o) =>
      o.id !== c.id && o.lastSeenAt > c.lastSeenAt && o.delistedAt === null && o.standing !== 'gone'
      && [...o.performers].some((p) => c.performers.has(p)));
    const label = (c: Upcoming) => `${c.id} '${c.name}' (${isoDay(c.dateStart)})`;

    let gone: Upcoming[] = [];
    const back: Upcoming[] = [];
    const relisted: string[] = [];
    const relistedAs = new Map<number, Upcoming>();
    for (const c of concerts) {
      if (c.delistedAt !== null) {
        const other = c.standing === 'on' ? undefined : newerListing(c);
        if (other) relistedAs.set(c.id, other);
        if (other || c.standing === 'on') back.push(c);
      } else if (c.standing === 'gone') {
        const other = newerListing(c);
        if (other) relisted.push(`${label(c)} → ${other.id}`);
        else gone.push(c);
      }
    }
    // Also those that another source still has: a broken page loses them, too
    const recent = concerts.filter((c) => c.droppedSince !== null && c.droppedSince > now - HOLD_SECONDS && !newerListing(c));
    const held = recent.length > Math.max(MAX_NEW_AT_ONCE, concerts.length / 10) ? recent : [];
    gone = gone.filter((c) => !held.includes(c));

    await setDelisted(gone, now, now);
    await setDelisted(back, null, now, relistedAs);
    await markListings(concerts.filter((c) => !held.includes(c)), now);
    reports.push({
      country, upcoming: concerts.length, held: held.length, relisted, gone: gone.map(label),
      back: back.map((c) => label(c) + (relistedAs.has(c.id) ? ` → ${relistedAs.get(c.id)!.id}` : '')),
      until: crawls.length === 0 ? null : crawls.reduce((a, b) => (b.startedAt > a.startedAt ? b : a)).until,
    });
  }
  return reports;
}

/** Has anything happened to what a search has found, that a concert's mark may hang on? No crawled page tells of it. */
export const someFoundChanged = async (since: number): Promise<boolean> => (await prisma.concertSource.count({
  where: {
    sourceId: { startsWith: FOUND },
    OR: [{ goneAt: { gte: since } }, { goneAt: null, concert: { delistedAt: { not: null } }, OR: [{ lastSeenAt: { gte: since } }, { listedAt: { gte: since } }] }],
  },
})) > 0;

/** updateDelisted() with its result in the log and in a JobRun row. null: a run is at it already. */
export function checkDelisted(now?: number): Promise<RunResult | null> {
  const tag = jobTag('delisted');
  return runTask({ job: 'delisted', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, async (signal) => {
    const reports = await updateDelisted(now, signal);
    if (reports.length === 0) return { outcome: 'DONE', summary: 'no upcoming concerts' };
    const held: string[] = [];
    for (const r of reports) {
      for (const c of r.gone) console.log(`${tag} no longer listed: concert ${c}`);
      for (const c of r.back) console.log(`${tag} listed again: concert ${c}`);
      if (r.held) {
        held.push(`${r.country}: ${r.held} of ${r.upcoming} upcoming concerts vanished from the crawled pages at once; not marked. Is the page parser broken?`);
        console.error(`${tag} ${held.at(-1)}`);
      }
    }
    const count = (f: (r: DelistedReport) => number) => reports.reduce((n, r) => n + f(r), 0);
    const relisted = reports.flatMap((r) => r.relisted);
    if (relisted.length > 0) console.log(`${tag} listed under another number: ${relisted.join(', ')}`);
    const partly = reports.flatMap((r) => (r.until === null || r.until === Infinity ? [] : `${r.country} (before ${isoDay(r.until)})`));
    if (partly.length > 0) console.log(`${tag} not crawled to the end: ${partly.join(', ')}`);
    return {
      outcome: 'DONE',
      summary: `${count((r) => r.upcoming)} upcoming concerts in ${reports.length} countries: `
        + `${count((r) => r.gone.length)} newly gone, ${count((r) => r.back.length)} back`,
      error: held.join(' ') || null,
    };
  });
}
