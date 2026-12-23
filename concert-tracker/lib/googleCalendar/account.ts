/**
 * A user's calendar "Concerts" in Google Calendar (#237), docs/GOOGLE_CALENDAR.md: switched on,
 * shown in the settings, switched off. Server only.
 */
import { earliestToday } from '@/lib/concertDates';
import { CALENDAR_SCOPE, googleApp, type Grant } from '@/lib/google/api';
import { type Account, link } from '@/lib/identities';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { deleteCalendar, newAccess, revoke } from './api';
import { inTurn, isBusy, openToken, RESTS, sealToken, syncCalendar } from './sync';

const nowSec = () => Math.floor(Date.now() / 1000);
/** The way back from Google waits this long for the first concerts. The rest gets there while the settings are open. */
const FIRST_MS = 5_000;

export interface CalendarState {
  /** This server has an app at Google. */
  available: boolean;
  /** The Google account that is connected here, for signing in too. */
  account: string | null;
  /** So many concerts to come are marked Going. */
  going: number;
  calendar: {
    entries: number;
    /** Unix seconds: when all was as it should be. */
    checkedAt: number | null;
    trouble: 'retry' | 'refused' | 'gone' | 'ended' | null;
    problem: string | null;
    /** Being changed at this moment. */
    busy: boolean;
  } | null;
}

export async function getCalendarState(userId: number): Promise<CalendarState> {
  // Asked first: once it isn't, what is read after this is the finished result.
  const busy = isBusy(userId);
  const [app, identity, going, calendar, entries] = await Promise.all([
    googleApp(),
    prisma.identity.findUnique({ where: { userId_provider: { userId, provider: 'google' } }, select: { name: true } }),
    prisma.userConcert.count({ where: { userId, status: 'GOING', concert: { dateEnd: { gte: earliestToday(nowSec()) } } } }),
    prisma.googleCalendar.findUnique({ where: { userId } }),
    prisma.calendarEntry.count({ where: { userId, sent: { not: null } } }),
  ]);
  return {
    available: app !== null,
    account: identity?.name ?? null,
    going,
    calendar: calendar && calendar.state !== 'off' ? {
      entries,
      checkedAt: calendar.checkedAt,
      trouble: calendar.state === 'ok' ? null : (calendar.state as NonNullable<CalendarState['calendar']>['trouble']),
      problem: calendar.problem,
      busy,
    } : null,
  };
}

/** Does what this user is Going to get into their Google Calendar by itself? 'off': it could. Null: this server has no app at Google. */
export async function calendarSwitch(userId: number): Promise<'on' | 'off' | null> {
  const [app, calendar] = await Promise.all([googleApp(), prisma.googleCalendar.findUnique({ where: { userId }, select: { state: true } })]);
  if (!app) return null;
  return calendar && !RESTS.includes(calendar.state) ? 'on' : 'off';
}

/**
 * They have come back from Google with a yes. The account signs them in from now on, too (#196).
 * `taken`: it signs in somebody else. `other`: another one signs them in already. `unticked`: they
 * have left out the calendar on Google's page. Nothing is kept then.
 */
export async function connectCalendar(userId: number, account: Account, grant: Grant | undefined, origin: string, now = nowSec()): Promise<'connected' | 'taken' | 'other' | 'unticked' | 'failed'> {
  if (!grant) return 'failed';
  if (!grant.scopes.split(' ').includes(CALENDAR_SCOPE)) return 'unticked';
  const data = { refreshToken: sealToken(grant.refresh), origin: origin.slice(0, 255), state: 'ok', problem: null, told: null, nextAt: null, updatedAt: now };
  const ended = await retryWrite(() => prisma.$transaction(async (tx) => {
    const known = await tx.identity.findUnique({ where: { userId_provider: { userId, provider: 'google' } }, select: { subject: true } });
    if (known && known.subject !== account.subject) return 'other';
    if (!(await link(tx, userId, 'google', account, now))) return 'taken';
    await tx.googleCalendar.upsert({ where: { userId }, update: data, create: { userId, createdAt: now, ...data } });
    return 'connected';
  }));
  if (ended !== 'connected') return ended;
  console.log(`[job=calendar] user ${userId}: connected`);
  await firstLook(userId);
  // It is there from before, and they have deleted it since: now they want one.
  if (await prisma.googleCalendar.count({ where: { userId, state: 'gone' } })) await lookAgain(userId, now);
  return ended;
}

/** Look at it now, as far as that goes in a moment. It stands, whatever comes of it: the settings say what. */
async function firstLook(userId: number): Promise<void> {
  const looking = syncCalendar(userId, { check: true }).catch((e) => console.error(`[job=calendar] user ${userId} failed:`, e));
  await Promise.race([looking, new Promise((resolve) => setTimeout(resolve, FIRST_MS).unref())]);
}

/** "Try again", and after they have deleted the calendar there: a new one. */
export async function lookAgain(userId: number, now = nowSec()): Promise<void> {
  await inTurn(userId, () => retryWrite(() => prisma.$transaction(async (tx) => {
    const { count } = await tx.googleCalendar.updateMany({ where: { userId, state: 'gone' }, data: { calendarId: null, state: 'ok', problem: null, updatedAt: now } });
    if (count > 0) await tx.calendarEntry.deleteMany({ where: { userId } });
  })));
  await firstLook(userId);
}

/**
 * Switch it off and give the permission back. `keep`: the calendar stays there with what is in it, and
 * is used again if they switch it on again. `delete`: it goes there, too. `forget`: it stays, but the
 * next one may be another account's. → why nothing was changed; null: it is off.
 */
export const disconnectCalendar = (userId: number, how: 'keep' | 'delete' | 'forget'): Promise<string | null> => inTurn(userId, async () => {
  const [app, calendar] = await Promise.all([googleApp(), prisma.googleCalendar.findUnique({ where: { userId } })]);
  if (!calendar || (calendar.state === 'off' && how === 'keep')) return null;
  const remove = how === 'delete';
  const refresh = openToken(calendar.refreshToken);
  if (remove && calendar.calendarId && calendar.state !== 'gone' && calendar.state !== 'off') {
    if (!app || !refresh) return "The app can't get at it any more. Delete it in Google Calendar.";
    const access = await newAccess(app, refresh);
    const reply = access.kind === 'ok' ? await deleteCalendar({ access: access.value }, calendar.calendarId) : access;
    if (reply.kind !== 'ok' && reply.kind !== 'missing') return `Google didn't delete the calendar: ${reply.detail}. Nothing was changed.`;
  }
  await retryWrite(() => (how === 'keep' && calendar.calendarId && calendar.state !== 'gone'
    ? prisma.googleCalendar.updateMany({ where: { userId }, data: { state: 'off', refreshToken: '', problem: null, told: null, checkedAt: null, updatedAt: nowSec() } })
    : prisma.googleCalendar.deleteMany({ where: { userId } }))); // the entries too
  // If Google doesn't answer, it stays among the apps in their Google account, and nobody here has the key to it.
  const gone = refresh && (await revoke(refresh));
  console.log(`[job=calendar] user ${userId}: disconnected${remove ? ', calendar deleted' : ''}${gone && gone.kind === 'ok' ? '' : ', permission not given back'}`);
  return null;
});
