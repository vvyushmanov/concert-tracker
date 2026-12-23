/**
 * Keeps the calendar "Concerts" in a user's Google Calendar as it should be (#237),
 * docs/GOOGLE_CALENDAR.md: every concert they are Going to, as this app has it now. Looked at right
 * after a click on a mark, after each crawl and once a day (lib/jobSchedule.ts). Server only.
 */
import { randomBytes } from 'node:crypto';
import { type CalendarEntry, type GoogleCalendar, NotificationType } from '@prisma/client';
import { earliestToday, isUpcoming } from '@/lib/concertDates';
import { googleApp } from '@/lib/google/api';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { trimNotifications } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { publicUrl } from '@/lib/publicUrl';
import { retryWrite } from '@/lib/retryWrite';
import { open, seal } from '@/lib/secretBox';
import { type As, createCalendar, deleteCalendar, deleteEvent, insertEvent, lookAtCalendar, newAccess, patchEvent, type Reply } from './api';
import { type Entry, entryOf, eventFor } from './entries';

export const NAME = 'Concerts';
const ABOUT = 'The concerts you marked as Going. Concert Tracker keeps it up to date: what you add here yourself, it leaves alone.';
/** This long without an answer, and the user hears of it: what they see there may be old. */
const SILENCE = 2 * 86_400;
/** After trouble, a round leaves this calendar alone for so long. The others don't wait for it. */
const WAIT = { retry: 3600, refused: 6 * 3600 };
/** Of the whole round. A first one with a hundred concerts takes less than a minute for each user. */
const DEADLINE_S = 30 * 60;

const PURPOSE = 'google-calendar-refresh-token';
export const sealToken = (token: string) => seal(token, PURPOSE);
export const openToken = (sealed: string) => open(sealed, PURPOSE);

const nowSec = () => Math.floor(Date.now() / 1000);
/** Nothing is done in these states until the user says so. */
export const RESTS = ['ended', 'gone', 'off'];

/** The last work on each user's calendar. On globalThis: the start-up hook and the routes are separate bundles. */
const last = ((globalThis as { __googleCalendars?: Map<number, Promise<unknown>> }).__googleCalendars ??= new Map());
export const isBusy = (userId: number) => last.has(userId);
/** One after the other for one user: two at once would each put the same concert there. */
export async function inTurn<T>(userId: number, work: () => Promise<T>): Promise<T> {
  const before = last.get(userId) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(work);
  last.set(userId, mine);
  try {
    return await mine;
  } finally {
    if (last.get(userId) === mine) last.delete(userId);
  }
}

/** Nothing more can be done in this round. */
class Stop extends Error {
  constructor(readonly state: 'retry' | 'refused' | 'ended' | 'gone', readonly detail: string) {
    super(detail);
  }
}
function must<T>(reply: Reply<T>): T {
  if (reply.kind === 'ok') return reply.value;
  throw new Stop(reply.kind === 'refused' || reply.kind === 'ended' ? reply.kind : 'retry', reply.detail);
}

interface Change {
  concertId: number;
  known: CalendarEntry | undefined;
  entry: Entry;
}
/** What is different there from how it should be. A concert that is over stays as it was, unless its mark is taken off. */
async function differences({ userId, origin }: GoogleCalendar, now: number): Promise<{ put: Change[]; remove: CalendarEntry[] }> {
  const [marks, follows, entries] = await Promise.all([
    prisma.userConcert.findMany({
      where: { userId, status: 'GOING' },
      select: { concert: { include: { cityMapping: true, countryObj: true, artists: { include: { artist: { select: { id: true, name: true } } }, orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }] } } } },
      orderBy: { concert: { dateStart: 'asc' } },
    }),
    prisma.userArtist.findMany({ where: { userId }, select: { artistId: true, favorite: true } }),
    prisma.calendarEntry.findMany({ where: { userId } }),
  ]);
  const favorite = new Map(follows.map((f) => [f.artistId, f.favorite]));
  const going = new Set(marks.map(({ concert }) => concert.id));
  const put = marks.flatMap(({ concert }): Change[] => {
    if (!isUpcoming(concert, earliestToday(now))) return [];
    const known = entries.find((e) => e.concertId === concert.id);
    // Without how often they are played: the title would change with every song.
    const artists = concert.artists.map(({ isPrimary, artist }) => ({ isPrimary, artist: { ...artist, followed: favorite.has(artist.id), favorite: favorite.get(artist.id) } }));
    const entry = entryOf({ ...concert, performers: JSON.parse(concert.performers), artists }, publicUrl() ?? origin);
    return known?.sent && !eventFor(entry, JSON.parse(known.sent)) ? [] : [{ concertId: concert.id, known, entry }];
  });
  return { put, remove: entries.filter((e) => e.concertId === null || !going.has(e.concertId)) };
}

/** How many entries were changed, or why it isn't as it should be. */
export type Synced = { changed: number } | { trouble: string };
interface How {
  /** Look at the calendar there also when nothing has to change: the user may have deleted it, or taken the permission back. */
  check?: boolean;
  signal?: AbortSignal;
  now?: number;
}

/** Null: there is nothing to keep, or only the user can go on. */
export const syncCalendar = (userId: number, how: How = {}): Promise<Synced | null> => inTurn(userId, () => sync(userId, how));

async function sync(userId: number, { check = false, signal, now = nowSec() }: How): Promise<Synced | null> {
  const [app, calendar] = await Promise.all([googleApp(), prisma.googleCalendar.findUnique({ where: { userId } })]);
  if (!app || !calendar || RESTS.includes(calendar.state)) return null;
  const { put, remove } = await differences(calendar, now);
  if (!check && calendar.calendarId && put.length + remove.length === 0) return { changed: 0 };

  let changed = 0;
  const bad: string[] = [];
  try {
    const refresh = openToken(calendar.refreshToken);
    if (refresh === null) throw new Stop('ended', "this server can't read the stored login");
    const as: As = { access: must(await newAccess(app, refresh, signal)), signal };
    const id = calendar.calendarId ?? (await make(as, userId));
    let there = false;
    /** An answer that something is missing can mean one entry, or the whole calendar. */
    const calendarIsThere = async () => {
      if (there) return;
      const reply = await lookAtCalendar(as, id);
      // One that was made a moment ago nobody has deleted: Google doesn't know it everywhere yet.
      if (reply.kind === 'missing') throw new Stop(calendar.calendarId ? 'gone' : 'retry', reply.detail);
      must(reply);
      there = true;
    };
    if (check && calendar.calendarId) await calendarIsThere();

    for (const { eventId } of remove) {
      signal?.throwIfAborted();
      const reply = await deleteEvent(as, id, eventId);
      if (reply.kind === 'missing') await calendarIsThere();
      else must(reply);
      await prisma.calendarEntry.deleteMany({ where: { userId, eventId } });
      changed++;
    }
    for (const { concertId, known, entry } of put) {
      signal?.throwIfAborted();
      const eventId = known?.eventId ?? randomBytes(16).toString('hex'); // Google takes 0-9 and a-v
      if (!known) await prisma.calendarEntry.create({ data: { userId, eventId, concertId } });
      let reply: Reply<true>;
      if (known?.sent) reply = await patchEvent(as, id, eventId, eventFor(entry, JSON.parse(known.sent))!);
      else {
        reply = await insertEvent(as, id, eventId, eventFor(entry, null)!);
        // Nobody can have deleted what was never there: Google doesn't know a new calendar everywhere yet.
        if (reply.kind === 'missing') {
          await calendarIsThere();
          throw new Stop('retry', reply.detail);
        }
        // The last time it did arrive, and only the answer was lost.
        if (reply.kind === 'exists') reply = await patchEvent(as, id, eventId, eventFor(entry, null)!);
      }
      // They have deleted this entry there: then it stays away, until they take the mark off and set it again.
      if (reply.kind === 'missing') await calendarIsThere();
      else if (reply.kind === 'bad') {
        bad.push(`concert ${concertId}: ${reply.detail}`);
        continue;
      } else must(reply);
      await prisma.calendarEntry.updateMany({ where: { userId, eventId }, data: { sent: JSON.stringify(entry) } });
      changed++;
    }
    if (bad.length > 0) throw new Stop('retry', bad.join('. '));
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    await trouble(calendar, e, now);
    return { trouble: e.detail };
  }
  await prisma.googleCalendar.updateMany({ where: same(calendar), data: { state: 'ok', problem: null, told: null, checkedAt: now, nextAt: null, updatedAt: now } });
  if (changed > 0) console.log(`[job=calendar] user ${userId}: ${changed} concert(s) changed there`);
  return { changed };
}

/** Not once the user has connected again meanwhile: that is another pod's work during a rollout, else it would wait. */
const same = ({ userId, refreshToken }: GoogleCalendar) => ({ userId, refreshToken });

async function make(as: As, userId: number): Promise<string> {
  const calendarId = must(await createCalendar(as, NAME, ABOUT));
  const { count } = await retryWrite(() => prisma.googleCalendar.updateMany({ where: { userId, calendarId: null }, data: { calendarId } }));
  if (count > 0) return calendarId;
  await deleteCalendar(as, calendarId);
  throw new Stop('retry', 'the calendar was being made twice');
}

/** Keep why, and tell the user once if their calendar isn't kept up to date any more. */
async function trouble(calendar: GoogleCalendar, { state: kind, detail }: Stop, now: number): Promise<void> {
  const { userId, checkedAt, told } = calendar;
  // One timeout among the refusals doesn't make them new.
  const state = kind === 'retry' && calendar.state === 'refused' ? 'refused' : kind;
  console.warn(`[job=calendar] user ${userId}: ${state}: ${detail}`);
  // Has it never worked, then they are in the settings at this moment, and read it there. Who deletes the calendar knows it.
  const message = told === state || checkedAt === null ? null
    : state === 'ended' ? `Google Calendar is no longer connected: your calendar “${NAME}” isn't kept up to date any more. Connect it again in the settings.`
    : state === 'refused' ? `Google doesn't let the app into your calendar “${NAME}” any more: ${detail}. The app goes on trying. Until then the calendar may be out of date.`
    : state === 'retry' && now - checkedAt >= SILENCE ? `Your calendar “${NAME}” couldn't be brought up to date for two days: ${detail}. The app goes on trying.`
    : null;
  const nextAt = state === 'retry' || state === 'refused' ? now + WAIT[state] : null;
  const done = await retryWrite(() => prisma.$transaction(async (tx) => {
    const { count } = await tx.googleCalendar.updateMany({ where: same(calendar), data: { state, problem: detail.slice(0, 255), nextAt, ...(message && { told: state }), updatedAt: now } });
    if (count > 0 && message) await tx.notification.create({ data: { userId, type: NotificationType.CALENDAR, message, createdAt: now } });
    return count > 0;
  }));
  if (done && message) await trimNotifications(userId);
}

/** After a click on a mark. Never rejects, and nobody waits for it: the mark is saved either way. */
export const kickCalendar = (userId: number): void =>
  void syncCalendar(userId).catch((e) => console.error(`[job=calendar] user ${userId} failed:`, e));

/** For lib/jobSchedule.ts: somebody's calendar couldn't be changed the last time, and it is time to try again. */
export const someCalendarWaits = async (now = nowSec()) =>
  (await googleApp()) !== null && (await prisma.googleCalendar.count({ where: { state: { notIn: RESTS }, nextAt: { lte: now } } })) > 0;

/** Everybody's calendar. One user's trouble neither stops nor delays the rest. null: another round is at work. */
export function syncCalendars(now = nowSec()): Promise<RunResult | null> {
  const tag = jobTag('calendar');
  return runTask({ job: 'calendar', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, async (signal) => {
    let [looked, waiting, changed, failed] = [0, 0, 0, false];
    const troubles: string[] = [];
    const calendars = (await googleApp()) === null ? [] : await prisma.googleCalendar.findMany({ where: { state: { notIn: RESTS } }, orderBy: { userId: 'asc' } });
    for (const { userId, nextAt, problem } of calendars) {
      signal.throwIfAborted();
      // Not all is well between two tries either.
      if (nextAt !== null && nextAt > now) {
        waiting++;
        troubles.push(`user ${userId}: ${problem}`);
        continue;
      }
      const done = await syncCalendar(userId, { check: true, signal, now }).catch((e) => {
        signal.throwIfAborted();
        failed = true;
        console.error(`${tag} user ${userId} failed:`, e);
        return { trouble: e instanceof Error ? e.message : String(e) };
      });
      if (!done) continue;
      looked++;
      if ('trouble' in done) troubles.push(`user ${userId}: ${done.trouble}`);
      else changed += done.changed;
    }
    return {
      outcome: failed ? 'FAILED' : troubles.length > 0 ? 'PARTIAL' : 'DONE',
      summary: looked + waiting === 0 ? 'nobody has one' : `${looked} calendar(s) looked at, ${changed} concert(s) changed there${waiting > 0 ? `, ${waiting} not tried again yet` : ''}`,
      error: troubles.join('. ') || null,
    };
  });
}
