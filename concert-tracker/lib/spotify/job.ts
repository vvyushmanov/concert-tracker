/**
 * When Spotify is asked (#165): in the web process, a minute after it starts and every half hour.
 * Each round in which somebody is due has its row in JobRun (lib/jobRuns.ts). Server only.
 */
import { recordRun, type RunOf, type RunResult } from '@/lib/jobRuns';
import { enrichUserMetadata } from '@/lib/metadataJobs';
import { prisma } from '@/lib/prisma';
import { ProviderGuard } from '@/lib/providers/guard';
import { SPOTIFY } from '@/lib/providers/spotifyPhotos';
import { spotifyApp } from './account';
import { collectPlays, EVERY, nextCollection, remindOfEnd } from './collect';
import { recountPlays } from './count';
import { compareFollows } from './follows';
import { findRenamed } from './names';
import { refreshPlaylists } from './playlist';
import { askForPhotosAgain } from './photos';
import { readTop } from './top';

const AFTER_START_MS = 60_000;
const SOON_MS = 1_000;

/** On globalThis: the start-up hook and the routes are separate bundles (as in lib/flights/job.ts). */
interface JobState {
  timer: NodeJS.Timeout | null;
  running: boolean;
  /** The next run is for a change somebody made. */
  kicked?: boolean;
}
const state = ((globalThis as { __spotifyJob?: JobState }).__spotifyJob ??= { timer: null, running: false });

/** One user after the other; one that fails doesn't stop the rest. */
export async function runSpotify(now?: number): Promise<RunResult> {
  const troubles: string[] = [];
  let failed = false;
  const each = async (userIds: number[], work: (userId: number) => Promise<void>) => {
    for (const userId of userIds) {
      await work(userId).catch((e) => {
        failed = true;
        troubles.push(`user ${userId}: ${e instanceof Error ? e.message : e}`);
        console.error(`[job=spotify] user ${userId} failed:`, e);
      });
    }
  };
  let asked = 0;
  let stored = 0;
  const accounts = await prisma.spotifyAccount.findMany({ select: { userId: true, collectPlays: true, state: true, problem: true } });
  // Refused ones are asked once a day. Until then they are in trouble still, whatever the others got. Without an app nobody is.
  const app = await spotifyApp();
  const waiting = new Map(accounts.filter((a) => app && a.collectPlays && (a.state === 'refused' || a.state === 'retry')).map((a) => [a.userId, a.problem]));
  await each(accounts.map((a) => a.userId), async (userId) => {
    const got = await collectPlays(userId, now);
    if (!got) {
      if (waiting.has(userId)) troubles.push(`user ${userId}: ${waiting.get(userId)}`);
      return;
    }
    asked++;
    if ('trouble' in got) troubles.push(`user ${userId}: ${got.trouble}`);
    else stored += got.stored;
  });
  await each(accounts.map((a) => a.userId), (userId) => readTop(userId, now));
  let compared = 0;
  await each(accounts.map((a) => a.userId), async (userId) => {
    const done = await compareFollows(userId, now);
    if (!done) return;
    compared++;
    if (done.trouble) troubles.push(`user ${userId}: follows: ${done.trouble}`);
    if (done.pulled.length + done.pushed > 0) console.log(`[job=spotify] user ${userId}: ${done.pulled.length} artist(s) followed here, ${done.pushed} there`);
    if (done.created > 0) enrichUserMetadata(userId);
  });
  let playlists = 0;
  const connected = app ? await prisma.spotifyAccount.findMany({ where: { state: { not: 'ended' } }, select: { userId: true } }) : [];
  await each(connected.map((a) => a.userId), async (userId) => {
    const done = await refreshPlaylists(userId, now);
    playlists += done.changed;
    troubles.push(...done.troubles.map((trouble) => `user ${userId}: ${trouble}`));
  });
  await remindOfEnd(now);
  const guard = await ProviderGuard.load(SPOTIFY, 'Spotify', '[job=spotify]');
  await each((await prisma.spotifyFileRange.groupBy({ by: ['userId'] })).map((r) => r.userId), (userId) => findRenamed(userId, guard));
  // Everybody, also without a connection or a play: 12 months move on.
  await each((await prisma.userArtist.groupBy({ by: ['userId'] })).map((f) => f.userId), (id) => recountPlays(id, now));
  return {
    outcome: failed ? 'FAILED' : troubles.length > 0 ? 'PARTIAL' : 'DONE',
    summary: [asked > 0 && `${asked} user(s) asked for, ${stored} new play(s)`, compared > 0 && `follows of ${compared} compared`, playlists > 0 && `${playlists} playlist(s) changed`].filter(Boolean).join(', ') || 'nobody was due',
    error: troubles.join('. ') || null,
  };
}

/**
 * A round, with its row if somebody is due. One in which nobody is has none, half an hour after half
 * an hour, unless the last row says something else: trouble that has come or gone since (#177). The
 * plays of before are counted in it all the same.
 */
export async function spotifyRound(startedBy: RunOf['startedBy'], now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  const due = await nextCollection();
  if (due !== null && due <= now) return recordRun({ job: 'spotify', startedBy }, () => runSpotify(now));
  const result = await runSpotify(now);
  const last = await prisma.jobRun.findFirst({ where: { job: 'spotify', outcome: { not: 'RUNNING' } }, orderBy: { id: 'desc' }, select: { outcome: true } });
  const good = result.outcome === 'DONE';
  if (good === (last === null || last.outcome === 'DONE')) return;
  if (good && due !== null && (last?.outcome !== 'PARTIAL' || await triesAgain())) return; // the round of the next try says whether it is over
  await recordRun({ job: 'spotify', startedBy }, async () => result);
}

/** A comparison of follows or a playlist got no answer and waits for its next try. One that threw or was interrupted left only its row. */
async function triesAgain(): Promise<boolean> {
  const [follows, playlists] = await Promise.all([
    prisma.spotifyAccount.count({ where: { state: { not: 'ended' }, followsProblem: { not: null }, followsNextAt: { not: null } } }),
    prisma.concertPlaylist.count({ where: { problem: { not: null }, nextAt: { not: null }, user: { spotifyAccount: { state: { not: 'ended' } } } } }),
  ]);
  return follows + playlists > 0;
}

async function run(): Promise<void> {
  if (state.running) return;
  state.running = true;
  const startedBy = state.kicked ? 'user' : 'schedule';
  state.kicked = false;
  let next = EVERY * 1000;
  try {
    await spotifyRound(startedBy);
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
  await askForPhotosAgain(prisma);
  state.kicked = true;
  if (state.timer && !state.running) schedule(SOON_MS);
}
