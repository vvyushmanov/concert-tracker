/**
 * When Spotify is asked (#165): in the web process, a minute after it starts and every half hour.
 * Without connected users this does nothing. Server only.
 */
import { prisma } from '@/lib/prisma';
import { collectPlays, EVERY, nextCollection, remindOfEnd } from './collect';
import { recountPlays } from './count';

const AFTER_START_MS = 60_000;
const SOON_MS = 1_000;

/** On globalThis: the start-up hook and the routes are separate bundles (as in lib/flights/job.ts). */
interface JobState {
  timer: NodeJS.Timeout | null;
  running: boolean;
}
const state = ((globalThis as { __spotifyJob?: JobState }).__spotifyJob ??= { timer: null, running: false });

/** One user after the other; one that fails doesn't stop the rest. */
export async function runSpotify(now?: number): Promise<void> {
  const each = async (userIds: number[], work: (userId: number) => Promise<void>) => {
    for (const userId of userIds) await work(userId).catch((e) => console.error(`[job=spotify] user ${userId} failed:`, e));
  };
  await each((await prisma.spotifyAccount.findMany({ select: { userId: true } })).map((a) => a.userId), (id) => collectPlays(id, now));
  await remindOfEnd(now);
  // Everybody with plays, also without a connection: 12 months move on, and Last.fm may have been read.
  await each((await prisma.spotifyPlay.groupBy({ by: ['userId'] })).map((p) => p.userId), (id) => recountPlays(id, now));
}

async function run(): Promise<void> {
  if (state.running) return;
  state.running = true;
  let next = EVERY * 1000;
  try {
    await runSpotify();
    // Somebody who connected between two rounds is due before the next one.
    const due = await nextCollection();
    if (due !== null) next = Math.min(next, Math.max(due * 1000 - Date.now(), AFTER_START_MS) + SOON_MS);
  } catch (e) {
    console.error('[job=spotify] failed:', e);
  } finally {
    state.running = false;
    schedule(next);
  }
}

function schedule(ms: number): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => void run(), ms);
  state.timer.unref?.();
}

export function scheduleSpotify(): void {
  if (!state.timer) schedule(AFTER_START_MS);
}

/**
 * The app's ID or secret was changed: try every connection again. A wrong ID makes Spotify say
 * that the user has disconnected, so those count too. Who really has was told already (`told`).
 */
export async function checkSpotifyNow(): Promise<void> {
  await prisma.spotifyAccount.updateMany({ data: { state: 'ok', problem: null, troubleSince: null, nextAt: 0 } });
  if (state.timer && !state.running) schedule(SOON_MS);
}
