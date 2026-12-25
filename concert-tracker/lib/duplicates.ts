/**
 * Stored concerts that are one show, merged (#162). Server only.
 *
 * The writer attaches a new listing to the concert it belongs to, but it never merges two that are
 * stored. Sometimes only a later listing shows that they are one: a festival that now names the band
 * whose own evening is stored, too. What is one show, and whose data stays, is decided by the same
 * rules (lib/sameShow.ts).
 *
 * The oldest concert is kept with its id. It gets the listings of the others, so the next crawl
 * brings none of them back, and every user's mark, notes and privacy: the stronger mark, all the
 * notes, private if one was. Saved trips keep it. The merged ids become aliases: old links work.
 */
import { Prisma, type ConcertStatus } from '@prisma/client';
import { concertDayKey } from '@/lib/concertDates';
import { mayBeListed, type Coverage } from '@/lib/crawlCoverage';
import { crawlsByCountry } from '@/lib/delisted';
import { markLeading } from '@/lib/ingest/concert';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { canBeMerged, findShow, fold, knowsBetter, lineupOf, showOf, sourceIdFromUrl, type Show } from '@/lib/sameShow';

/** After a crawl it is one or two. More than this at once: a rule or the source has changed, and a person looks first. */
export const LIMIT = 10;
/** Then it stops after the show it is at. A test shortens it. */
export const DEADLINE = { seconds: 5 * 60 };
/** The weakest first. */
export const MARKS: ConcertStatus[] = ['NONE', 'INTERESTED', 'GOING'];
const MAX_NOTES_BYTES = 65_535; // UserConcert.notes is TEXT

const nowSec = () => Math.floor(Date.now() / 1000);

const FIELDS = {
  id: true, eventName: true, eventUrl: true, dateStart: true, dateEnd: true, venue: true, performers: true, createdAt: true,
  countryObj: { select: { code: true } },
  cityMapping: { select: { originalCity: true, cityNormalizedId: true } },
  sources: { select: { sourceId: true, listedAt: true } },
} satisfies Prisma.ConcertSelect;
type Stored = Prisma.ConcertGetPayload<{ select: typeof FIELDS }>;

/** One show: `keep` stays, the `others` go into it, and it says what `content` says. */
export interface Duplicates {
  keep: Stored;
  others: Stored[];
  content: Stored;
  show: Show;
}

export const idsOf = ({ keep, others }: Duplicates): number[] => [keep.id, ...others.map((c) => c.id)];

/** Two of them are one show. */
function joined(a: Duplicates, b: Duplicates): Duplicates {
  const [old, later] = a.keep.id < b.keep.id ? [a, b] : [b, a];
  const best = knowsBetter(later.show, old.show) ? later : old;
  return {
    keep: old.keep,
    others: [...old.others, later.keep, ...later.others].sort((x, y) => x.id - y.id),
    content: best.content,
    show: {
      ...best.show,
      numbers: [...new Set([...old.show.numbers, ...later.show.numbers])],
      listedAt: Math.max(old.show.listedAt ?? 0, later.show.listedAt ?? 0),
      mayBeListed: old.show.mayBeListed || later.show.mayBeListed,
    },
  };
}

/** What a stored concert says about its show, and `crawls` about its listings. */
export function storedShow(
  c: Pick<Stored, 'dateStart' | 'dateEnd' | 'venue' | 'performers' | 'eventUrl' | 'countryObj' | 'sources'> & { cityMapping: { cityNormalizedId: number } },
  crawls: Map<string, Coverage[]>,
): Show {
  const listedAt = Math.max(0, ...c.sources.map((s) => s.listedAt ?? 0));
  return {
    ...showOf({
      start: c.dateStart, end: c.dateEnd, cityId: c.cityMapping.cityNormalizedId, venue: c.venue, performers: c.performers,
      sourceId: sourceIdFromUrl(c.eventUrl), listings: c.sources.map((s) => s.sourceId), listedAt,
    }),
    mayBeListed: mayBeListed(crawls.get(c.countryObj.code), { dateStart: c.dateStart, lastSeenAt: listedAt }),
  };
}

/** The concerts that have the days and the city of another one, those of one evening together. Nobody else can be a duplicate. */
async function sameEvenings(db: Prisma.TransactionClient, where: Prisma.ConcertWhereInput): Promise<number[][]> {
  const concerts = await db.concert.findMany({ where, orderBy: { id: 'asc' }, select: { id: true, dateStart: true, dateEnd: true, cityMappingId: true } });
  // After the concerts: then none of them has a city that is missing here
  const cityOf = new Map((await db.cityMapping.findMany({ select: { id: true, cityNormalizedId: true } })).map((m) => [m.id, m.cityNormalizedId]));
  const evenings = new Map<string, number[]>();
  for (const c of concerts) {
    const key = `${c.dateStart} ${c.dateEnd} ${cityOf.get(c.cityMappingId)}`;
    const ids = evenings.get(key);
    if (ids) ids.push(c.id);
    else evenings.set(key, [c.id]);
  }
  return [...evenings.values()].filter((ids) => ids.length > 1);
}

/** Every group of concerts that are one show. */
export async function findDuplicates(
  db: Prisma.TransactionClient = prisma, where: Prisma.ConcertWhereInput = {}, crawls?: Map<string, Coverage[]>,
): Promise<Duplicates[]> {
  crawls ??= await crawlsByCountry(nowSec());
  const evenings = await sameEvenings(db, where);
  const duplicates: Duplicates[] = [];
  // Whole records only of these, and a part at a time: all concerts at once were 130 MB in memory (#269)
  while (evenings.length > 0) {
    const part = evenings.splice(0, 200);
    const stored = new Map((await db.concert.findMany({ where: { id: { in: part.flat() } }, select: FIELDS })).map((c) => [c.id, c]));
    for (const ids of part) {
      const shows: Duplicates[] = [];
      for (const c of ids.flatMap((id) => stored.get(id) ?? [])) {
        if (!canBeMerged(c)) continue;
        let one: Duplicates = { keep: c, others: [], content: c, show: storedShow(c, crawls) };
        // Again after each match: two bands' own evenings are one show once the festival with both is there
        for (let found; (found = findShow(one.show, shows.map((s) => s.show))) !== null; ) one = joined(shows.splice(found, 1)[0], one);
        shows.push(one);
      }
      duplicates.push(...shows.filter((d) => d.others.length > 0));
    }
  }
  return duplicates.sort((a, b) => a.keep.dateStart - b.keep.dateStart || a.keep.id - b.keep.id);
}

/** Those a person has to look at. Only when the last run left some: it reads every concert. */
export async function waitingDuplicates(): Promise<Duplicates[]> {
  const last = await prisma.jobRun.findFirst({
    where: { job: 'duplicates', outcome: { not: 'RUNNING' } }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], select: { outcome: true },
  });
  return last && last.outcome !== 'DONE' ? findDuplicates() : [];
}

/** For the log: what goes into what. */
function lineOf({ keep, others, content }: Duplicates): string {
  const one = (c: Stored) => `${c.id} "${c.eventName}" at ${c.venue || '?'} (${sourceIdFromUrl(c.eventUrl) ?? c.eventUrl})`;
  return `${concertDayKey(keep.dateStart)} ${keep.cityMapping.originalCity}: ${[keep, ...others].map(one).join(' + ')}`
    + ` → ${keep.id} "${content.eventName}" at ${content.venue || '?'}`;
}

/** One row per user on the kept concert → how many of them had marked or noted something. */
async function mergeMarks(tx: Prisma.TransactionClient, ids: number[]): Promise<number> {
  const [keepId] = ids;
  const byUser = new Map<number, Prisma.UserConcertGetPayload<object>[]>();
  // The kept concert has the lowest id: a user's row on it comes first
  for (const row of await tx.userConcert.findMany({ where: { concertId: { in: ids } }, orderBy: [{ concertId: 'asc' }, { id: 'asc' }] })) {
    byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row]);
  }
  let marked = 0;
  for (const [userId, rows] of byUser) {
    const all = [...new Set(rows.map((r) => (r.notes ?? '').trim()).filter(Boolean))];
    // The row with the strongest mark is the one that stays, the kept concert's own if equal
    const stays = rows.reduce((a, b) => (MARKS.indexOf(b.status) > MARKS.indexOf(a.status) ? b : a));
    if (all.length > 0 || stays.status !== 'NONE') marked++;
    if (rows.length === 1 && stays.concertId === keepId) continue;
    const notes = rows.length > 1 ? all.join('\n\n') || null : stays.notes;
    if (notes && Buffer.byteLength(notes) > MAX_NOTES_BYTES) throw new Error(`the notes of user ${userId} on concerts ${ids.join(', ')} are too long to join`);
    // (userId, concertId) is unique: free the place first
    await tx.userConcert.deleteMany({ where: { id: { in: rows.filter((r) => r !== stays).map((r) => r.id) } } });
    await tx.userConcert.update({
      where: { id: stays.id },
      data: {
        concertId: keepId, notes, isPrivate: rows.some((r) => r.isPrivate),
        createdAt: Math.min(...rows.map((r) => r.createdAt)), updatedAt: Math.max(...rows.map((r) => r.updatedAt)), // the user did nothing now
      },
    });
  }
  return marked;
}

/** The kept concert's artists are those of the listing it follows from now on. */
async function mergeLinks(tx: Prisma.TransactionClient, { keep, content, show: { lineup } }: Duplicates, ids: number[], now: number): Promise<void> {
  const elsewhere = (link: { concertId: number }) => Number(link.concertId !== content.id);
  const links = (await tx.artistConcert.findMany({ where: { concertId: { in: ids } }, include: { artist: { select: { name: true } } } }))
    .sort((a, b) => elsewhere(a) - elsewhere(b) || a.id - b.id);
  // A crawl for one user's artists linked only those, the first of them as the headliner:
  // another copy may have the rest of the lineup, and who is first in it
  const first = links.find((link) => fold(link.artist.name) === lineup[0])?.artistId;
  const wanted = new Map<number, { isPrimary: boolean; createdAt: number }>();
  for (const link of links) {
    const known = wanted.get(link.artistId);
    if (known) known.createdAt = Math.min(known.createdAt, link.createdAt);
    else if (!elsewhere(link) || lineup.includes(fold(link.artist.name))) wanted.set(link.artistId, { isPrimary: first === undefined ? link.isPrimary && !elsewhere(link) : link.artistId === first, createdAt: link.createdAt });
  }
  // Everybody with the day they first joined, or the merge would be news (lib/news.ts)
  for (const link of links.filter((l) => l.concertId === keep.id)) {
    const as = wanted.get(link.artistId);
    wanted.delete(link.artistId);
    if (!as) await tx.artistConcert.delete({ where: { id: link.id } });
    else if (as.isPrimary !== link.isPrimary || as.createdAt !== link.createdAt) {
      await tx.artistConcert.update({ where: { id: link.id }, data: { ...as, updatedAt: now } });
    }
  }
  await tx.artistConcert.createMany({ data: [...wanted].map(([artistId, as]) => ({ artistId, concertId: keep.id, ...as, updatedAt: now })) });
}

/** One transaction → what it did. null: they have changed since they were found, and aren't one show any more. */
const merge = (found: Duplicates, crawls: Map<string, Coverage[]>): Promise<string | null> => retryWrite(() => prisma.$transaction(async (tx) => {
  const ids = idsOf(found);
  const [keepId, ...others] = ids;
  // A click on one of them waits meanwhile, and isn't lost. Before anything is read: what is read then is the latest
  await tx.$queryRaw`SELECT id FROM Concert WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM UserConcert WHERE concertId IN (${Prisma.join(ids)}) FOR UPDATE`;
  const [d] = await findDuplicates(tx, { id: { in: ids } }, crawls);
  if (!d || idsOf(d).join() !== ids.join()) return null;

  const now = nowSec();
  const rows = await tx.concert.findMany({ where: { id: { in: ids } } });
  const [keep, content] = [d.keep, d.content].map(({ id }) => rows.find((c) => c.id === id)!);
  const marked = await mergeMarks(tx, ids);
  await mergeLinks(tx, d, ids, now);
  const moved = { where: { concertId: { in: others } }, data: { concertId: keepId } };
  await tx.concertSource.updateMany(moved);
  await tx.concertAlias.updateMany(moved);
  await tx.concertAlias.createMany({ data: others.map((oldId) => ({ oldId, concertId: keepId, createdAt: now })) });
  // Playlists on Spotify (#182): one per user, the kept concert's own if there is one
  const theirs = await tx.concertPlaylist.findMany({ where: { concertId: { in: ids } }, orderBy: { concertId: 'asc' }, select: { userId: true, concertId: true } });
  for (const [i, { userId, concertId }] of theirs.entries()) {
    if (concertId === keepId || theirs.findIndex((p) => p.userId === userId) !== i) continue;
    await tx.concertPlaylist.update({ where: { userId_concertId: { userId, concertId } }, data: { concertId: keepId } });
  }
  // Entries in Google Calendar (#237), the same way. One that is left over loses its concert, and is taken out there
  const entries = await tx.calendarEntry.findMany({ where: { concertId: { in: ids } }, orderBy: { concertId: 'asc' } });
  for (const [i, { userId, eventId, concertId }] of entries.entries()) {
    if (concertId === keepId || entries.findIndex((e) => e.userId === userId) !== i) continue;
    await tx.calendarEntry.update({ where: { userId_eventId: { userId, eventId } }, data: { concertId: keepId } });
  }

  // Saved trips (#217). One that has both keeps the concert once, a must if either was
  const inTrips = await tx.tripConcert.findMany({ where: { concertId: { in: ids } } });
  for (const tripId of new Set(inTrips.filter((t) => t.concertId !== keepId).map((t) => t.tripId))) {
    const its = inTrips.filter((t) => t.tripId === tripId);
    await tx.tripConcert.deleteMany({ where: { tripId, concertId: { in: ids } } });
    const { knownDay, knownCityId } = its.find((t) => t.concertId === keepId) ?? its[0];
    await tx.tripConcert.create({ data: { tripId, concertId: keepId, must: its.some((t) => t.must), knownDay, knownCityId } });
    await tx.trip.update({ where: { id: tripId }, data: { version: { increment: 1 } } }); // a page that is open on it takes the new plan
  }

  // What the users were told about one of them, or said to it, they were of all (#220)
  for (const what of ['near', 'seen']) {
    const told = await tx.tripTold.findMany({ where: { what: { in: others.map((id) => `${what}:${id}`) } } });
    await tx.tripTold.createMany({ data: told.map((t) => ({ ...t, what: `${what}:${keepId}` })), skipDuplicates: true });
  }

  await tx.concert.deleteMany({ where: { id: { in: others } } });
  // What the listing doesn't say stays, as in the writer
  const { eventName, eventUrl, venue, cityMappingId, countryId, performers, ticketLinks } = content;
  await tx.concert.update({
    where: { id: keepId },
    data: {
      eventName, eventUrl, venue, cityMappingId, countryId, performers, ticketLinks, updatedAt: now,
      ...(content.imageUrl && { imageUrl: content.imageUrl }),
      ...((content.postalCode || fold(venue) !== fold(keep.venue)) && { postalCode: content.postalCode }),
      ...((content.organizer || d.show.lineup[0] !== lineupOf(keep.performers)[0]) && { organizer: content.organizer, organizerUrl: content.organizerUrl }),
      ...(rows.some((c) => c.delistedAt === null) && { delistedAt: null }),
    },
  });
  await markLeading(tx, { id: keepId, eventUrl });
  return lineOf(d) + (marked ? `; ${marked} user(s) had marked it` : '');
}, { timeout: 30_000 }));

/**
 * Merge them, each by itself. `shown`: only these (idsOf), an admin has seen them, however many. Not
 * beside a batch that is being written: call it through betweenBatches() of the ingest worker.
 *
 * null: another run is at work.
 */
export function mergeDuplicates(shown?: number[][]): Promise<RunResult | null> {
  const tag = jobTag('duplicates');
  return runTask({ job: 'duplicates', startedBy: shown ? 'user' : 'schedule', deadlineS: DEADLINE.seconds, tag }, async (signal) => {
    const crawls = await crawlsByCountry(nowSec());
    let found = await findDuplicates(prisma, {}, crawls);
    if (shown) {
      const keys = new Set(shown.map(String));
      found = found.filter((d) => keys.has(String(idsOf(d))));
    } else if (found.length > LIMIT) {
      for (const d of found) console.log(`${tag} not merged: ${lineOf(d)}`);
      return { outcome: 'PARTIAL', summary: `${found.length} shows are stored more than once`, error: `None was merged: more than ${LIMIT} at once wait for an admin` };
    }
    let merged = 0;
    let reached = 0;
    const failed: string[] = [];
    for (const d of found) {
      if (signal.aborted) break;
      reached++;
      try {
        const line = await merge(d, crawls);
        if (!line) continue;
        merged++;
        console.log(`${tag} ${line}`);
      } catch (e) {
        failed.push(e instanceof Error ? e.message : String(e));
        console.error(`${tag} not merged: ${lineOf(d)}:`, e);
      }
    }
    // What the admin hasn't seen still waits for them: with DONE it would be off the page
    const left = shown ? (await findDuplicates(prisma, {}, crawls)).length : failed.length + found.length - reached;
    const all = shown?.length ?? found.length;
    return {
      outcome: left === 0 ? 'DONE' : 'PARTIAL',
      summary: found.length === 0 && left === 0 ? 'no show is stored more than once' : `${merged} of ${all} show(s) merged`,
      error: failed[0] ?? (left === 0 ? null : signal.aborted ? `It took too long: ${left} are left` : `${left} have changed since the list was made, or are new`),
    };
  });
}
