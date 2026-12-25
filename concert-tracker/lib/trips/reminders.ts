/**
 * What a user is told about a saved trip before it begins (#220): it is time to apply for a visa, a concert
 * of it was moved, or a new one fits into it. Cancelled ones are lib/delisted.ts, the flight price is
 * lib/flights/savedTrips.ts. docs/TRIPS.md has the rules in words.
 *
 * Nothing comes twice, whoever looks (another pod, a restart): what was told is written down in the
 * transaction that writes the message, while the trip is held (tell.ts).
 *
 * Server only. lib/jobSchedule.ts runs tellUsers() after a crawl and once a day.
 */
import { NotificationType } from '@prisma/client';
import { DAY_SECONDS as DAY, serverToday, utcDayStart } from '@/lib/concertDates';
import { artistsLabel, rowArtists } from '@/lib/concertRow';
import { isFoundId } from '@/lib/ingest/evenings';
import { readSaid, saidBy } from '@/lib/ingest/said';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { tellEverybody } from '@/lib/newsDigest';
import { trimNotifications } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { isListing } from '@/lib/sameShow';
import { COMMIT_LAG_SECONDS } from '@/lib/visits';
import { openPlan, type OpenPlan } from './address';
import { currentIds, loadTrip, type TripData } from './load';
import { otherConcerts, visasFor } from './rules';
import { tripPlans } from './saved';
import { holdTrip, SEEN, tell, telegramAt, visaTold } from './tell';
import { dayText, listed } from './view';
import { atLeast, SURE } from './visas';

/** A user takes less than a second, and so does a trip. */
const DEADLINE_S = 10 * 60;
const nowSec = () => Math.floor(Date.now() / 1000);

type Trip = Awaited<ReturnType<typeof tripPlans>>[number];
interface Context {
  now: number;
  today: number;
  /** When a message about it goes to Telegram; null: never. */
  telegramAt: number | null;
}

/** One of its concerts is on another day, or in another city, than the user knows. → messages */
async function tellMoved(trip: Trip, { now, today, telegramAt }: Context): Promise<number> {
  const rows = await prisma.tripConcert.findMany({
    where: { tripId: trip.id, concert: { delistedAt: null } }, // of one that is gone they are told when it is back
    include: { concert: { select: { dateStart: true, dateEnd: true, cityMappingId: true, eventName: true, performers: true, cityMapping: { select: { originalCity: true, cityNormalizedId: true } },
      sources: { where: { goneAt: null }, select: { sourceId: true, said: true } } } } },
  });
  const known = new Map((await prisma.cityMapping.findMany({ where: { id: { in: rows.flatMap((r) => r.knownCityId ?? []) } }, select: { id: true, cityNormalizedId: true } })).map((c) => [c.id, c.cityNormalizedId]));
  let messages = 0;
  for (const { concertId, knownDay, knownCityId, concert: c } of rows) {
    // A festival of which a band's page has named only that day so far, or names one more now, wasn't moved (#345). A
    // listing has all its days: when it begins on another one, it was, unless a page has the band on just that day
    const listed = c.sources.some((s) => isListing(s.sourceId));
    const stays = knownDay !== null && (knownDay === c.dateStart || c.sources.some((s) => {
      const said = isFoundId(s.sourceId) ? readSaid(s.said) : null;
      if (!said) return false;
      const { dateStart: from, dateEnd } = saidBy(said);
      const to = dateEnd ?? from;
      return from <= knownDay && to >= knownDay && from >= c.dateStart && to <= c.dateEnd && (!listed || from === to);
    }));
    const next = { knownDay: stays ? knownDay : c.dateStart, knownCityId: c.cityMappingId };
    if (next.knownDay === knownDay && next.knownCityId === knownCityId) continue;
    const what = [
      knownDay !== null && !stays && `on ${dayText(c.dateStart)}`,
      // Another spelling is the same city, and one that nobody knows any more is no news
      knownCityId !== null && known.has(knownCityId) && known.get(knownCityId) !== c.cityMapping.cityNormalizedId && `in ${c.cityMapping.originalCity}`,
    ].filter(Boolean).join(' ');
    messages += await retryWrite(() => prisma.$transaction(async (tx) => {
      const wanted = await holdTrip(tx, trip, 'gone', today);
      // Changed at this moment: the next run tells it, or the user wouldn't hear of it at all
      if (!wanted && !(await tx.trip.findFirst({ where: { id: trip.id, version: trip.version }, select: { id: true } }))) return 0;
      const { count } = await tx.tripConcert.updateMany({ where: { tripId: trip.id, concertId, knownDay, knownCityId }, data: next });
      if (count === 0 || !wanted || !what || (knownDay ?? 0) < today) return 0;
      const who = artistsLabel(rowArtists(c)) || c.eventName;
      await tell(tx, trip.userId, trip.id, `Moved: ${who} is ${what} now, it was planned for ${dayText(knownDay!)}. Check your trip “${trip.name}”.`, now, telegramAt);
      return 1;
    }));
  }
  return messages;
}

/** Days before the last day to apply for a visa. */
const STAGES = [{ days: 7, text: 'A week' }, { days: 14, text: 'Two weeks' }];
/** So far from a day that was told, the last day to apply is another one: the trip was put off, the user needs more time than they said, or it is another country's. */
const PUT_OFF = 7 * DAY;

async function tellVisa(trip: Trip, { plan }: OpenPlan, { rules }: TripData, { now, today, telegramAt }: Context): Promise<number> {
  // All that can still be applied for by the same day are one message. It doesn't say where to: nobody else gets to know a user's visas
  const days = Array.from(new Set(visasFor(plan!, rules).flatMap((v) => (v.state === 'need' ? v.by! : []))));
  let messages = 0;
  for (const by of days) {
    const stage = STAGES.find((s) => by - today <= s.days * DAY);
    // Who saved it later than that has seen the day on the page
    if (!stage || by - utcDayStart(trip.createdAt) < stage.days * DAY) continue;
    const left = (by - today) / DAY;
    const text = left === stage.days ? `${stage.text} left` : left === 0 ? 'The last day' : left === 1 ? 'One day left' : `${left} days left`;
    messages += await retryWrite(() => prisma.$transaction(async (tx) => {
      if (!(await holdTrip(tx, trip, 'visa', today))) return 0;
      if (await tx.tripTold.findFirst({ where: { tripId: trip.id, what: { startsWith: `visa:${stage.days}:` }, day: { gt: by - PUT_OFF, lt: by + PUT_OFF } }, select: { what: true } })) return 0;
      // The earlier message would say less than this one
      for (const s of STAGES.filter((s) => s.days >= stage.days)) {
        const what = { tripId: trip.id, what: visaTold(s.days, by) };
        await tx.tripTold.upsert({ where: { tripId_what: what }, update: { at: now }, create: { ...what, at: now, day: by } });
      }
      await tell(tx, trip.userId, trip.id, `${text} to apply for a visa for your trip “${trip.name}”: the last day is ${dayText(by)}.`, now, telegramAt);
      return 1;
    }));
  }
  return messages;
}

/** How many concerts a message names. */
const NAMED = 3;

/** Concerts of the user's artists that came since the trip was planned, and go with all it has. */
async function tellNear(trip: Trip, { plan }: OpenPlan, { concerts, rules, fresh }: TripData, { now, today, telegramAt }: Context): Promise<number> {
  if (plan!.picks.length === 0) return 0; // then it could be anywhere
  const fits = otherConcerts(concerts, plan!, rules).filter(({ concert: c, gone, visa }) =>
    fresh.includes(c.id) && gone.length === 0 && c.status === 'NONE' && (!visa || atLeast(visa.state, SURE)));
  if (fits.length === 0) return 0;
  // The message after a crawl leaves out what is told here (newsDigest.ts). One that came before, while its city was unknown say, was the one about it
  const digests = await prisma.notification.findMany({ where: { userId: trip.userId, type: NotificationType.NEW_CONCERTS, createdAt: { gte: trip.newSince } }, select: { concertId: true, concertIds: true } });
  const announced = new Set(await currentIds(digests.flatMap((d) => d.concertId ?? (JSON.parse(d.concertIds ?? '[]') as number[]))));
  return retryWrite(() => prisma.$transaction(async (tx) => {
    if (!(await holdTrip(tx, trip, 'near', today))) return 0;
    const told = new Set((await tx.tripTold.findMany({ where: { tripId: trip.id }, select: { what: true } })).map((t) => t.what));
    const list = fits.map((f) => f.concert).filter((c) => !announced.has(c.id) && !told.has(`near:${c.id}`) && !told.has(`${SEEN}${c.id}`));
    if (list.length === 0) return 0;
    await tx.tripTold.createMany({ data: list.map((c) => ({ tripId: trip.id, what: `near:${c.id}`, at: now })) });
    const names = list.map((c) => `${c.who} in ${c.city.name}, ${dayText(c.day)}`);
    // "and 1 more" would take as much room as the name
    const text = listed(names.length <= NAMED + 1 ? names : [...names.slice(0, NAMED), `${names.length - NAMED} more`]);
    await tell(tx, trip.userId, trip.id, `${list.length === 1 ? 'A new concert fits' : `${list.length} new concerts fit`} into your trip “${trip.name}”: ${text}.`, now, telegramAt);
    return 1;
  }));
}

async function tellAbout(trip: Trip, now: number): Promise<number> {
  const today = serverToday(now);
  const context: Context = { now, today, telegramAt: await telegramAt(trip.userId, now) };
  let messages = await tellMoved(trip, context);
  // For one that has begun there is nothing left to plan
  if (trip.plan.days.out > today) {
    const data = await loadTrip(trip.userId, trip.plan, now, trip.newSince - COMMIT_LAG_SECONDS);
    if (!('problem' in data)) {
      const open = openPlan(trip.plan, data.concerts, data.rules, () => [], true);
      messages += await tellVisa(trip, open, data, context);
      messages += await tellNear(trip, open, data, context);
    }
  }
  if (messages > 0) await trimNotifications(trip.userId);
  return messages;
}

/** The work of it. Another pod may do the same at this moment. */
export async function remindEverybody(now: number, tag: string, signal?: AbortSignal): Promise<RunResult> {
  const trips = await tripPlans({ dayBack: { gte: serverToday(now) } });
  let messages = 0;
  const failed: string[] = [];
  for (const trip of trips) {
    signal?.throwIfAborted();
    try {
      messages += await tellAbout(trip, now);
    } catch (e) {
      failed.push(`trip ${trip.id}: ${e instanceof Error ? e.message : String(e)}`);
      console.error(`${tag} trip ${trip.id}: not looked at, the next run tries again:`, e);
    }
  }
  return {
    outcome: failed.length > 0 ? 'FAILED' : 'DONE',
    summary: `${messages} message(s) for ${trips.length} trip(s)`,
    error: failed.length > 0 ? `${failed.length} trip(s) not looked at. ${failed[0]}` : null,
  };
}

/**
 * The job 'news': first what is new about the trips, then one message about all other new concerts, without
 * those a trip has just told about. null: a run is at it already.
 */
export function tellUsers(now: number = nowSec()): Promise<RunResult | null> {
  const tag = jobTag('news');
  return runTask({ job: 'news', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, async (signal) => {
    const parts = [await remindEverybody(now, tag, signal), await tellEverybody(now, tag, signal)];
    return {
      outcome: parts.some((p) => p.outcome === 'FAILED') ? 'FAILED' : 'DONE',
      summary: `trips: ${parts[0].summary}; new concerts: ${parts[1].summary}`,
      error: parts.flatMap((p) => p.error ?? []).join(' ') || null,
    };
  });
}
