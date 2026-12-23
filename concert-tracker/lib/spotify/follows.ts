/**
 * Keeps whom a user follows here and on Spotify in step (#179), docs/SPOTIFY.md: once a day, each
 * way with its own switch. It only ever adds. `SpotifyFollow` remembers whom it has seen there or
 * put there, so that somebody the user has unfollowed on one side doesn't come back from the other.
 * Server only.
 */
import { NotificationType } from '@prisma/client';
import { trimNotifications } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { notThere, spotifyApp } from './account';
import { FOLLOW_AT_ONCE, followedArtists, followOnSpotify, type Page, type SpotifyAnswer, type SpotifyArtist } from './api';
import { followFromSpotify, type Write } from './artists';
import { change } from './collect';
import { asUser } from './token';

const DAY = 86_400;
/** 50 a page. More than this is a list that never ends. */
const MAX_PAGES = 200;

const nowSec = () => Math.floor(Date.now() / 1000);

export interface Compared {
  /** Followed here now. */
  pulled: string[];
  /** Artists we didn't have before. */
  created: number;
  /** Followed there now. */
  pushed: number;
  /** Why it broke off. What was done before stays done. */
  trouble: string | null;
}

/** Compare one user's two lists, if it is time. Null: it isn't, or both switches are off. */
export async function compareFollows(userId: number, now: number = nowSec()): Promise<Compared | null> {
  const account = await prisma.spotifyAccount.findUnique({ where: { userId } });
  if (!account || account.state === 'ended' || account.followsNextAt === null || account.followsNextAt > now || !(account.pullFollows || account.pushFollows) || !(await spotifyApp())) return null;
  const mine = { userId, connectedAt: account.connectedAt };
  // Mine, unless another process took it at this moment.
  const { count } = await prisma.spotifyAccount.updateMany({ where: { ...mine, followsNextAt: account.followsNextAt }, data: { followsNextAt: now + DAY } });
  if (count === 0) return null;

  // Not once the user has disconnected: what they delete then must not come back.
  const write: Write = (work) => retryWrite(() => prisma.$transaction(async (tx) => {
    const still = await tx.$queryRaw<unknown[]>`SELECT userId FROM SpotifyAccount WHERE userId = ${userId} AND connectedAt = ${account.connectedAt} FOR UPDATE`;
    return still.length > 0 ? work(tx) : null;
  }));
  const remember = (ids: string[]) => write(async (tx) => {
    await tx.spotifyFollow.updateMany({ where: { userId, spotifyId: { in: ids } }, data: { there: true } });
    await tx.spotifyFollow.createMany({ data: ids.map((spotifyId) => ({ userId, spotifyId, there: true })), skipDuplicates: true });
    return true;
  });

  const done: Compared = { pulled: [], created: 0, pushed: 0, trouble: null };
  const end = async (trouble: string | null): Promise<Compared> => {
    await prisma.spotifyAccount.updateMany({ where: mine, data: { followsProblem: trouble?.slice(0, 255) ?? null, ...(trouble === null && { followsAt: now }), updatedAt: now } });
    // It works again, as after a wrong key of the app: the next end is news.
    if (trouble === null) await prisma.spotifyAccount.updateMany({ where: { ...mine, told: 'ended' }, data: { told: null } });
    if (trouble) console.warn(`[job=spotify] user ${userId}: follows not compared: ${trouble}`);
    return { ...done, trouble };
  };

  // The whole list or none of it: who is missing from half a list would look new tomorrow.
  const there = new Map<string, SpotifyArtist>();
  let next: string | null = null;
  for (let page = 0; ; page++) {
    const cursor: string | null = next;
    const answer: SpotifyAnswer<Page<SpotifyArtist>> = await asUser(userId, (access) => followedArtists(access, cursor), now);
    if (answer.kind === 'ended' && !account.collectPlays) {
      // Else the collector finds out and says so.
      const message = account.told === 'ended' ? null : "Spotify is no longer connected, so whom you follow there and here isn't compared any more. Connect it again in the settings.";
      await change(account, { state: 'ended', problem: answer.detail.slice(0, 255), troubleSince: now, told: 'ended' }, message, now);
    }
    if (answer.kind !== 'ok') return end(answer.detail);
    for (const artist of answer.value.items) there.set(artist.id, artist);
    next = answer.value.next;
    if (next === null) break;
    if (page >= MAX_PAGES) return end('a list without an end');
  }

  const seen = new Map((await prisma.spotifyFollow.findMany({ where: { userId } })).map((f) => [f.spotifyId, f.there]));
  // The first time since they switched it on or connected: who is there already is for the user to pick.
  const added = account.followsSeen ? [...there.values()].filter((a) => !seen.get(a.id)) : [];
  if (account.pullFollows && added.length > 0) {
    const { names, created } = await followFromSpotify(userId, added, write);
    Object.assign(done, { pulled: names, created });
  }
  if (!(await remember([...there.keys()]))) return done;
  await write(async (tx) => {
    await tx.spotifyFollow.updateMany({ where: { userId, there: true, spotifyId: { notIn: [...there.keys()] } }, data: { there: false } });
    await tx.spotifyAccount.updateMany({ where: mine, data: { followsSeen: true } });
  });
  if (done.pulled.length > 0) {
    const some = done.pulled.slice(0, 5).join(', ');
    const message = `You follow ${done.pulled.length === 1 ? 'one more artist' : `${done.pulled.length} more artists`} here now, as on Spotify: ${some}${done.pulled.length > 5 ? ` and ${done.pulled.length - 5} more` : ''}.`;
    await write((tx) => tx.notification.create({ data: { userId, type: NotificationType.SPOTIFY, message, createdAt: now } }));
    await trimNotifications(userId);
  }

  if (account.pushFollows) {
    const missing = (await notThere(userId)).filter((id) => !there.has(id));
    for (let i = 0; i < missing.length; i += FOLLOW_AT_ONCE) {
      const part = missing.slice(i, i + FOLLOW_AT_ONCE);
      const answer = await asUser(userId, (access) => followOnSpotify(access, part), now);
      if (answer.kind !== 'ok') return end(answer.detail);
      // At once: the next comparison must not take them for new ones there.
      done.pushed += part.length;
      if (!(await remember(part))) return done;
    }
  }
  return end(null);
}

/** Switch one way or the other on or off. On: compared with the next round. */
export async function setFollows(userId: number, { pull, push }: { pull?: boolean; push?: boolean }, now: number = nowSec()): Promise<void> {
  const account = await prisma.spotifyAccount.findUnique({ where: { userId } });
  if (!account) return;
  const pullFollows = pull ?? account.pullFollows;
  const pushFollows = push ?? account.pushFollows;
  await prisma.spotifyAccount.updateMany({
    where: { userId, connectedAt: account.connectedAt },
    data: { pullFollows, pushFollows, ...(pullFollows && !account.pullFollows && { followsSeen: false }), followsNextAt: pullFollows || pushFollows ? now : null, followsProblem: null, updatedAt: now },
  });
}
