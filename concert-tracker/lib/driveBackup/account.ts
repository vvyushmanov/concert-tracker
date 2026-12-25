/**
 * The copy of a user's backup on their Google Drive (#326), docs/BACKUP.md: switched on, shown in the settings,
 * read again, switched off. Server only.
 */
import { createHash } from 'node:crypto';
import { MAX_BYTES } from '@/lib/backup/pack';
import { codeOf } from '@/lib/codeOf';
import { DRIVE_SCOPE, googleApp, type Grant } from '@/lib/google/api';
import { type Account, linkSame } from '@/lib/identities';
import { prisma } from '@/lib/prisma';
import { publicUrl } from '@/lib/publicUrl';
import { retryWrite } from '@/lib/retryWrite';
import { download, listFiles } from './api';
import { accessFor, copyBackup, hostOf, isBusy, must, RESTS, sealToken, SILENCE, Stop } from './copy';
import { copiesIn, serverLabel } from './copies';

const nowSec = () => Math.floor(Date.now() / 1000);
/** The page waits this long for a copy. The rest gets there while the settings are open. */
const WAIT_MS = 5_000;

export interface DriveState {
  /** This server has an app at Google. */
  available: boolean;
  /** The Google account that is connected here, for signing in too. */
  account: string | null;
  drive: {
    /** Unix seconds: the newest copy, and the last time it had all that is the user's. */
    copiedAt: number | null;
    checkedAt: number | null;
    nextAt: number;
    /** Copies from before are there, and none has been made since: they may want one of them back first. */
    found: boolean;
    /** No good look for two days. */
    late: boolean;
    trouble: 'retry' | 'refused' | 'ended' | null;
    problem: string | null;
    /** Being copied at this moment. */
    busy: boolean;
  } | null;
}

export async function getDriveState(userId: number, now = nowSec()): Promise<DriveState> {
  const busy = isBusy(userId); // first: once it isn't, what is read after this is the finished result
  const [app, identity, row] = await Promise.all([
    googleApp(),
    prisma.identity.findUnique({ where: { userId_provider: { userId, provider: 'google' } }, select: { name: true } }),
    prisma.driveBackup.findUnique({ where: { userId } }),
  ]);
  return {
    available: app !== null,
    account: identity?.name ?? null,
    drive: row && row.state !== 'off' ? {
      copiedAt: row.copiedAt,
      checkedAt: row.checkedAt,
      nextAt: row.nextAt,
      found: row.state === 'ok' && !row.firstLook && row.checkedAt === null && !busy,
      late: now - (row.checkedAt ?? row.createdAt) >= SILENCE,
      trouble: row.state === 'ok' ? null : (row.state as NonNullable<DriveState['drive']>['trouble']),
      problem: row.problem,
      busy,
    } : null,
  };
}

/**
 * They have come back from Google with a yes. The account signs them in from now on, too (#196).
 * `taken`: it signs in somebody else. `other`: another one signs them in already. `unticked`: they have left out
 * Drive on Google's page. Nothing is kept then. If copies from before are there, no new one is made before
 * tomorrow, so that they can bring back what is in them first.
 */
export async function connectDrive(userId: number, account: Account, grant: Grant | undefined, origin: string, now = nowSec()): Promise<'connected' | 'taken' | 'other' | 'unticked' | 'failed'> {
  if (!grant) return 'failed';
  if (!grant.scopes.split(' ').includes(DRIVE_SCOPE)) return 'unticked';
  const problem = await retryWrite(() => prisma.$transaction(async (tx) => {
    const wrong = await linkSame(tx, userId, 'google', account, now);
    if (wrong) return wrong;
    const before = await tx.driveBackup.findUnique({ where: { userId }, select: { origin: true } });
    // The copies are known by it: another way to the same server is no other server
    const data = {
      refreshToken: sealToken(grant.refresh), origin: (publicUrl() ?? before?.origin ?? origin).slice(0, 255),
      state: 'ok', problem: null, told: null, firstLook: true, copiedAt: null, checkedAt: null, nextAt: now, createdAt: now, updatedAt: now,
    };
    await tx.driveBackup.upsert({ where: { userId }, update: data, create: { userId, ...data } });
    return null;
  }));
  if (problem) return problem;
  console.log(`[job=drive-backup] user ${userId}: connected`);
  await soon(copyBackup(userId, { asked: true }), userId);
  return 'connected';
}

/** As far as it gets in a moment. It goes on, and the settings say how it ended. */
const soon = (work: Promise<unknown>, userId: number): Promise<unknown> => Promise.race([
  work.catch((e) => console.error(`[job=drive-backup] user ${userId} failed: ${codeOf(e)}`)),
  new Promise((resolve) => { setTimeout(resolve, WAIT_MS).unref(); }),
]);

/** "Copy now". */
export async function copyNow(userId: number): Promise<void> {
  if (!isBusy(userId)) await soon(copyBackup(userId, { asked: true }), userId);
}

/**
 * Switch it off. The copies stay there, and so does the permission, with the key to give it back: Google would
 * take back all this app may do for the user, on every server that shares the app (lib/google/disconnect.ts).
 */
export async function switchDriveOff(userId: number): Promise<void> {
  const { count } = await retryWrite(() => prisma.driveBackup.updateMany({
    where: { userId, state: { not: 'off' } },
    data: { state: 'off', problem: null, told: null, updatedAt: nowSec() },
  }));
  if (count > 0) console.log(`[job=drive-backup] user ${userId}: switched off`);
}

/** The account is disconnected. The next one may be another. */
export const forgetDrive = (userId: number) => retryWrite(() => prisma.driveBackup.deleteMany({ where: { userId } }));

/** Why there is no copy to be had, for the user. */
export class NoCopy extends Error {}

/** Google's side of it. Trouble here changes nothing in the row: that is for the daily look. */
async function asked<T>(userId: number, work: (as: Awaited<ReturnType<typeof accessFor>>, origin: string) => Promise<T>): Promise<T> {
  const row = await prisma.driveBackup.findUnique({ where: { userId } });
  if (!row || RESTS.includes(row.state)) throw new NoCopy('Google Drive is not connected.');
  try {
    return await work(await accessFor(row), row.origin);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    throw new NoCopy(e.state === 'ended' ? 'Google Drive is no longer connected. Connect it again.' : `Google Drive didn't answer as it should: ${e.detail}. Try again in a minute.`);
  }
}

export interface CopyToChoose {
  id: string;
  md5: string;
  /** Unix seconds. */
  at: number;
  bytes: number;
  /** Another server, or another profile here. Null: it is of this one. */
  from: string | null;
}

/** All copies the app sees there, also those of its other servers, and the folder with this one's. */
export const listCopies = (userId: number): Promise<{ copies: CopyToChoose[]; folder: string | null }> => asked(userId, async (as, origin) => {
  const files = must(await listFiles(as));
  const mine = serverLabel(origin);
  return {
    copies: copiesIn(files).map(({ id, md5, at, bytes, server, user }) => ({ id, md5, at, bytes, from: server !== mine ? hostOf(server) : user !== String(userId) ? 'another profile here' : null })),
    folder: files.find((f) => f.folder && f.labels.server === mine)?.id ?? null,
  };
});

/** The text of one of them, as it was in the list: `md5` says whether it still is. */
export const readCopy = (userId: number, id: string, md5: string): Promise<string> => asked(userId, async (as) => {
  const copy = copiesIn(must(await listFiles(as))).find((c) => c.id === id);
  if (!copy || copy.md5 !== md5) throw new NoCopy('This copy is not there any more, or it was changed. Choose another one.');
  const content = must(await download(as, copy.id, MAX_BYTES));
  if (createHash('md5').update(content).digest('hex') !== md5) throw new NoCopy("The copy didn't arrive whole. Try again.");
  return content.toString('utf8');
});

