/**
 * A copy of a user's backup on their Google Drive (#326), docs/BACKUP.md: once a day, when something of theirs
 * has changed. What is there is asked of Google each time, nothing about it is kept here. Server only.
 */
import { createHash } from 'node:crypto';
import { type DriveBackup, NotificationType } from '@prisma/client';
import { exportBackup } from '@/lib/backup/export';
import { type Backup, NotABackup, readBackup } from '@/lib/backup/format';
import { MAX_BYTES } from '@/lib/backup/pack';
import { alone, Busy } from '@/lib/backup/turn';
import { codeOf } from '@/lib/codeOf';
import { concertDayKey } from '@/lib/concertDates';
import { googleApp } from '@/lib/google/api';
import { type As, FULL, newAccess, type Reply } from '@/lib/google/http';
import { turnsFor } from '@/lib/inTurn';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { trimNotifications } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { open, seal } from '@/lib/secretBox';
import { type DriveFile, listFiles, makeFolder, removeFile, upload } from './api';
import { copiesIn, serverLabel, tooMany } from './copies';

const HOUR = 3600;
const DAY = 24 * HOUR;
/** This long without a good look, and the user hears of it. */
export const SILENCE = 2 * DAY;
/** Until the next look. After a good one a little less than a day: each day's would come later than the last one's. */
const NEXT = { good: 23 * HOUR, retry: HOUR, refused: 6 * HOUR };
/** The concerts in a copy change without the user, and don't count as a change: a new one now and then has them as they are. */
const OLD = 30 * DAY;
/** Of the whole round. Whoever it doesn't get to is next in the one after it. */
const DEADLINE_S = 30 * 60;

const PURPOSE = 'google-drive-refresh-token';
export const sealToken = (token: string) => seal(token, PURPOSE);
export const openToken = (sealed: string) => open(sealed, PURPOSE);

const nowSec = () => Math.floor(Date.now() / 1000);
/** Nothing is done in these states until the user says so. */
export const RESTS = ['ended', 'off'];

export const { isBusy, inTurn } = turnsFor('drive-backup');

/** It ends here for now. `ours`: something for whoever looks after this server; else it is the user's own affair. */
export class Stop extends Error {
  constructor(readonly state: 'retry' | 'refused' | 'ended', readonly detail: string, readonly ours: 'no' | 'yes' | 'bug' = 'yes') {
    super(detail);
  }
}
export function must<T>(reply: Reply<T>): T {
  if (reply.kind === 'ok') return reply.value;
  if (reply.kind === 'full') throw new Stop('refused', reply.detail, 'no');
  if (reply.kind === 'ended') throw new Stop('ended', reply.detail, 'no');
  throw new Stop(reply.kind === 'refused' ? 'refused' : 'retry', reply.detail);
}

/** Leave to ask Google for this user. */
export async function accessFor({ refreshToken }: DriveBackup, signal?: AbortSignal): Promise<As> {
  const app = await googleApp();
  if (!app) throw new Stop('refused', 'this server has no app at Google any more');
  const refresh = openToken(refreshToken);
  if (refresh === null) throw new Stop('ended', "this server can't read the stored login", 'no');
  return { access: must(await newAccess(app, refresh, signal)), signal };
}

/** Of what is the user's. When it was made and what the concerts look like by now makes no other backup. */
function sumOf({ madeAt: _madeAt, concerts: _concerts, ...theirs }: Backup): string {
  const sum = createHash('sha256');
  for (const [key, value] of Object.entries(theirs)) sum.update(`${key}\n${JSON.stringify(value)}\n`); // one after the other: all at once is the whole text again
  return sum.digest('hex');
}

/** What is to be put there. Null: the newest copy has it all. */
const whatIsNew = (userId: number, known: string | null, now: number, signal?: AbortSignal) => alone(async () => {
  const backup = await exportBackup(userId, now);
  const sum = sumOf(backup);
  if (sum === known) return null;
  const text = JSON.stringify(backup);
  const content = Buffer.from(text);
  if (content.length > MAX_BYTES) throw new Stop('refused', `it is larger than the ${MAX_BYTES / 1e6} MB this app can read again`);
  readBackup(text, now); // nobody finds out on the day they need it
  return { sum, content, md5: createHash('md5').update(content).digest('hex') };
}, 5 * 60_000, signal);

export type Copied =
  | { copied: boolean }
  /** Copies from before are there: the user is asked first whether they want one of them back. */
  | { waits: number }
  | { trouble: string; ours: Stop['ours'] };
interface How {
  /** The user waits for it, and reads there how it ended. */
  asked?: boolean;
  signal?: AbortSignal;
  now?: number;
}

/** Null: there is nothing to do, or another process is at it. */
export const copyBackup = (userId: number, how: How = {}): Promise<Copied | null> => inTurn(userId, () => copy(userId, how));

async function copy(userId: number, { asked = false, signal, now = nowSec() }: How): Promise<Copied | null> {
  const row = await prisma.driveBackup.findUnique({ where: { userId } });
  if (!row || RESTS.includes(row.state) || (!asked && row.nextAt > now)) return null;
  // First of all: whatever happens now, it doesn't begin again at once, nor in another process
  const { count } = await retryWrite(() => prisma.driveBackup.updateMany({ where: { ...same(row), nextAt: row.nextAt }, data: { nextAt: now + NEXT.retry } }));
  if (count === 0) return null;

  let made: DriveFile | null = null;
  let copiedAt: number | null;
  try {
    const as = await accessFor(row, signal);
    const files = must(await listFiles(as));
    const labels = { server: serverLabel(row.origin), user: String(userId) };
    const all = copiesIn(files);
    const mine = all.filter((c) => c.server === labels.server && c.user === labels.user);
    copiedAt = mine[0]?.at ?? null;
    if (row.foundBefore === null) {
      // Kept in the row: when Google doesn't answer at first, a later look has to ask the user all the same
      const found = all.length > 0;
      const waits = found && { state: 'ok', problem: null, told: null, copiedAt, nextAt: now + DAY };
      await retryWrite(() => prisma.driveBackup.updateMany({ where: same(row), data: { ...waits, foundBefore: found, updatedAt: now } }));
      if (found) return { waits: all.length };
    }
    const fresh = await whatIsNew(userId, mine[0] && now - mine[0].at < OLD ? mine[0].sum : null, now, signal);
    if (fresh) {
      signal?.throwIfAborted();
      const folder = files.find((f) => f.folder && f.labels.server === labels.server)?.id ?? must(await makeFolder(as, `Concert Tracker (${hostOf(row.origin)})`, { server: labels.server }));
      const { sum, md5, content } = fresh;
      made = must(await upload(as, folder, `concert-tracker-${concertDayKey(now)}.json`, { ...labels, sum, md5 }, content));
      if (made.md5 !== md5) {
        await removeFile(as, made.id);
        throw new Stop('retry', "the copy didn't arrive whole");
      }
      copiedAt = made.at;
      // Only now, and it is no trouble if one stays: the next copy tries it again
      for (const { id } of tooMany([...copiesIn([made]), ...mine])) {
        const gone = await removeFile(as, id);
        if (gone.kind !== 'ok' && gone.kind !== 'missing') console.warn(`[job=drive-backup] user ${userId}: an old copy stays for now: ${gone.detail}`);
      }
    }
  } catch (e) {
    signal?.throwIfAborted();
    const stop = stopOf(e, userId);
    await trouble(row, stop, now, asked);
    return { trouble: stop.detail, ours: stop.ours };
  }
  await retryWrite(() => prisma.driveBackup.updateMany({ where: same(row), data: { state: 'ok', problem: null, told: null, foundBefore: false, copiedAt, checkedAt: now, nextAt: now + NEXT.good, updatedAt: now } }));
  if (made) console.log(`[job=drive-backup] user ${userId}: copied, ${made.bytes} bytes`);
  return { copied: made !== null };
}

/** Not once the user has switched it off or connected again meanwhile. */
const same = ({ userId, refreshToken }: DriveBackup) => ({ userId, refreshToken, state: { not: 'off' } });
export const hostOf = (origin: string) => URL.parse(origin)?.host ?? origin;

function stopOf(e: unknown, userId: number): Stop {
  if (e instanceof Stop) return e;
  if (e instanceof Busy) return new Stop('retry', 'another backup was being made', 'no');
  // Only what readBackup() says itself has no values in it
  console.error(`[job=drive-backup] user ${userId} failed: ${e instanceof NotABackup ? e.message : codeOf(e)}`);
  return new Stop('retry', "this server couldn't make the backup", 'bug');
}

/** Keep why, and tell the user once that there are no copies any more. `here`: they are looking at the settings. */
async function trouble(row: DriveBackup, { state: kind, detail }: Stop, now: number, here: boolean): Promise<void> {
  const { userId, told } = row;
  // One timeout among the refusals doesn't make them new.
  const state = kind === 'retry' && row.state === 'refused' ? 'refused' : kind;
  console.warn(`[job=drive-backup] user ${userId}: ${state}: ${detail}`);
  const message = told === state || here ? null
    : state === 'ended' ? "Google Drive is no longer connected: your backup isn't copied there any more. Connect it again in the settings."
    : state === 'refused' ? `The daily copy of your backup doesn't get onto your Google Drive: ${detail}. The app goes on trying.`
    : now - (row.checkedAt ?? row.createdAt) >= SILENCE ? `Your backup couldn't be copied to Google Drive for two days: ${detail}. The app goes on trying.`
    : null;
  const nextAt = now + (state === 'ended' ? 0 : NEXT[state]);
  const done = await retryWrite(() => prisma.$transaction(async (tx) => {
    const { count } = await tx.driveBackup.updateMany({ where: same(row), data: { state, problem: detail.slice(0, 255), nextAt, ...(message && { told: state }), updatedAt: now } });
    if (count > 0 && message) await tx.notification.create({ data: { userId, type: NotificationType.BACKUP, message, createdAt: now } });
    return count > 0;
  }));
  if (done && message) await trimNotifications(userId);
}

/** For lib/jobSchedule.ts: it is time for somebody's copy. */
export const someCopyIsDue = async (now = nowSec()) =>
  (await googleApp()) !== null && (await prisma.driveBackup.count({ where: { state: { notIn: RESTS }, nextAt: { lte: now } } })) > 0;

/** Everybody whose time has come. One user's trouble doesn't stop the rest. null: another round is at work. */
export function copyBackups(now = nowSec()): Promise<RunResult | null> {
  const tag = jobTag('drive-backup');
  return runTask({ job: 'drive-backup', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, async (signal) => {
    let [looked, waiting, copied, failed] = [0, 0, 0, false];
    const troubles: string[] = [];
    const rows = await prisma.driveBackup.findMany({ where: { state: { notIn: RESTS } }, orderBy: [{ nextAt: 'asc' }, { userId: 'asc' }] });
    for (const { userId, nextAt, state, problem } of rows) {
      signal.throwIfAborted();
      if (nextAt > now) {
        if (state === 'ok') continue;
        waiting++;
        if (problem !== FULL) troubles.push(`user ${userId}: ${problem}`); // not all is well between two tries either
        continue;
      }
      const done = await copyBackup(userId, { signal, now }).catch((e): Copied => {
        signal.throwIfAborted();
        console.error(`${tag} user ${userId} failed: ${codeOf(e)}`);
        return { trouble: codeOf(e), ours: 'bug' };
      });
      if (!done) continue;
      looked++;
      if ('trouble' in done) {
        if (done.ours !== 'no') troubles.push(`user ${userId}: ${done.trouble}`);
        failed ||= done.ours === 'bug';
      } else if ('copied' in done && done.copied) copied++;
    }
    return {
      outcome: failed ? 'FAILED' : troubles.length > 0 ? 'PARTIAL' : 'DONE',
      summary: rows.length === 0 ? 'nobody has one' : `${looked} backup(s) looked at, ${copied} copied${waiting > 0 ? `, ${waiting} not tried again yet` : ''}`,
      error: troubles.join('. ') || null,
    };
  });
}
