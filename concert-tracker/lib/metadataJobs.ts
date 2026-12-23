/**
 * The metadata job (lib/metadata/) and who starts it: the schedule (lib/jobSchedule.ts), somebody who
 * follows an artist, and an admin who presses the button. Always in the background; how it ended is in a
 * JobRun row.
 *
 * Runs over many artists take turns: two at once would ask about the same ones. One for a single
 * artist doesn't wait for them, since somebody has just followed it and looks at the page. All share
 * MusicBrainz's one request a second (takeTurn).
 *
 * Server only.
 */
import type { JobOutcome, Prisma } from '@prisma/client';
import { jobTag } from '@/lib/jobLog';
import type { JobProgress } from '@/lib/jobProgress';
import { runJob, runsHere, runTask, type OwnRun, type RunOf, type RunResult } from '@/lib/jobRuns';
import { ASK_AGAIN } from '@/lib/metadata/askAgain';
import { fetchMetadata } from '@/lib/metadata/job';
import { prisma } from '@/lib/prisma';
import { COVER_ART } from '@/lib/providers/coverArt';
import { FANART } from '@/lib/providers/fanart';
import { MUSICBRAINZ } from '@/lib/providers/musicbrainz';
import { SPOTIFY } from '@/lib/providers/spotifyPhotos';
import { recountPlays } from '@/lib/spotify/count';

/** 733 artists took 36 min. A run that is stopped has stored what it found, and the next one goes on from there. */
const DEADLINE_S = 3 * 3600;
/** One artist takes seconds. */
const ONE_ARTIST_S = 10 * 60;
const PLAYCOUNTS = '-playcounts';

const run = (artists: Prisma.ArtistWhereInput, scope: string | undefined, startedBy: RunOf['startedBy'], deadlineS = DEADLINE_S) => {
  const tag = jobTag('metadata', scope);
  return runTask({ job: 'metadata', scope, startedBy, deadlineS, tag }, (signal, own) => fetchMetadata(artists, tag, signal, own));
};

/** What a newly followed artist lacks. */
export function enrichArtistMetadata(artistId: number): void {
  void run({ id: artistId }, `artist-${artistId}`, 'user', ONE_ARTIST_S);
}

/** How long an admin waits for it on the artist's page. MusicBrainz can take longer: the run goes on. */
const WAIT_MS = 20_000;

export interface NewImage {
  /** What came of it. 'searching': nobody knows yet. 'unanswered': see `problem`; what there was stays. */
  outcome: 'new' | 'same' | 'none' | 'unanswered' | 'searching';
  problem: string | null;
}

/** Ask every source about an artist again, also the one of the image there is. null: no such artist. */
export async function lookForImageAgain(artistId: number, waitMs = WAIT_MS): Promise<NewImage | null> {
  const imageOf = () => prisma.artist.findUnique({ where: { id: artistId }, select: { imageUrl: true } });
  const before = await imageOf();
  if (!before) return null;
  await prisma.artist.updateMany({ where: { id: artistId }, data: { imageCheckedAt: ASK_AGAIN } });
  let timer: NodeJS.Timeout | undefined;
  const result = await Promise.race([
    run({ id: artistId }, `artist-${artistId}`, 'user', ONE_ARTIST_S),
    new Promise<'searching'>((resolve) => { timer = setTimeout(resolve, waitMs, 'searching'); }),
  ]);
  clearTimeout(timer);
  if (result === 'searching' || result === null) return { outcome: 'searching', problem: null }; // null: pressed twice
  const after = await imageOf();
  if (after?.imageUrl && after.imageUrl !== before.imageUrl) return { outcome: 'new', problem: null };
  if (result.outcome !== 'DONE') return { outcome: 'unanswered', problem: result.error ?? null };
  return { outcome: after?.imageUrl ? 'same' : 'none', problem: null };
}

/** The runs over many artists that wait for their turn, by scope. On globalThis: the start-up hook and the routes are separate bundles. */
const queue = ((globalThis as { __metadataQueue?: { last: Promise<unknown>; waiting: Map<string, Promise<RunResult | null>> } }).__metadataQueue
  ??= { last: Promise.resolve(), waiting: new Map() });

/** One that waits already will see whatever has been added until its turn: another one isn't needed. */
function inTurn(artists: Prisma.ArtistWhereInput, scope: string | undefined, startedBy: RunOf['startedBy']): Promise<RunResult | null> {
  const key = scope ?? '';
  const waits = queue.waiting.get(key);
  if (waits) return waits;
  const mine = queue.last.then(() => {
    queue.waiting.delete(key);
    return run(artists, scope, startedBy);
  });
  queue.waiting.set(key, mine);
  queue.last = mine;
  return mine;
}

/** What all of a user's artists lack: after a sync or an import has added many. */
export function enrichUserMetadata(userId: number): void {
  void inTurn({ userStats: { some: { userId } } }, `u${userId}`, 'user');
}

/** What all artists lack. null: it was at work already. */
export const enrichAllArtists = (startedBy: RunOf['startedBy']) => inTurn({}, undefined, startedBy);

/** Did a run for one artist or user that began since then leave something behind? The next one of all artists makes up for it. */
export const unfinishedSince = async (at: number): Promise<boolean> =>
  (await prisma.jobRun.count({
    where: {
      job: 'metadata', startedAt: { gte: at }, outcome: { in: ['PARTIAL', 'FAILED', 'INTERRUPTED'] },
      scope: { not: null }, NOT: { scope: { endsWith: PLAYCOUNTS } }, // those are Last.fm's, that run doesn't ask it
    },
  })) > 0;

/** Read a user's numbers from Last.fm again. Done when they are shown right; never rejects. */
export async function refreshPlaycounts(userId: number): Promise<void> {
  const tag = jobTag('metadata-user', `u${userId}`);
  await runJob('refresh_playcounts.py', ['--user-id', String(userId), '--no-color-log'], { job: 'metadata', scope: `u${userId}${PLAYCOUNTS}`, startedBy: 'user', tag });
  // However it ended: Last.fm's new numbers may hold what Spotify had added to the old ones.
  await recountPlays(userId).catch((e) => console.error(`${tag} Spotify's plays not counted:`, e));
  enrichUserMetadata(userId);
}

/** What an admin sees of the refresh of all artists (#192). */
export interface RefreshState {
  now: number;
  /** The run over many artists that is at work, whoever started it and for whom: there is one at a time. */
  running: { startedAt: number; startedBy: string; stopsAt: number | null; all: boolean; progress: JobProgress | null } | null;
  /** The last one of all artists. INTERRUPTED: the server was restarted, and nobody saw when it ended. */
  last: { startedAt: number; finishedAt: number | null; outcome: JobOutcome; summary: string | null; error: string | null } | null;
  /** Whom no run asks before `until` (ProviderCooldown). */
  paused: { name: string; until: number; reason: string }[];
}

const PROVIDER: Record<string, string> = { [MUSICBRAINZ]: 'MusicBrainz', [FANART]: 'fanart.tv', [SPOTIFY]: 'Spotify', [COVER_ART]: 'Cover Art Archive' };

/** All artists, or all of a user's. */
const ofMany = ({ scope }: OwnRun) => scope === undefined || /^u\d+$/.test(scope);

/** Start it, unless a run over many artists is at work or waits: the page shows that one. */
export function refreshAllMetadata(): boolean {
  if (queue.waiting.size > 0 || runsHere('metadata').some(ofMany)) return false;
  void enrichAllArtists('user');
  return true;
}

export async function metadataRefreshState(now = Math.floor(Date.now() / 1000)): Promise<RefreshState> {
  const here = runsHere('metadata');
  const [last, pauses] = await Promise.all([
    prisma.jobRun.findFirst({
      where: { job: 'metadata', scope: null, id: { notIn: here.flatMap(({ id }) => id ?? []) } },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      select: { startedAt: true, finishedAt: true, outcome: true, summary: true, error: true },
    }),
    prisma.providerCooldown.findMany({ where: { provider: { in: Object.keys(PROVIDER) }, nextAttemptAt: { gt: now } }, orderBy: { nextAttemptAt: 'asc' } }),
  ]);
  const at = here.find(ofMany);
  return {
    now,
    running: at ? { startedAt: at.startedAt, startedBy: at.startedBy, stopsAt: at.stopsAt, all: at.scope === undefined, progress: at.progress } : null,
    // A run of a process that is gone, before sweep() has found it
    last: last && (last.outcome === 'RUNNING' || last.outcome === 'INTERRUPTED' ? { ...last, outcome: 'INTERRUPTED', finishedAt: null } : last),
    paused: pauses.map(({ provider, nextAttemptAt, reason }) => ({ name: PROVIDER[provider], until: nextAttemptAt, reason })),
  };
}
