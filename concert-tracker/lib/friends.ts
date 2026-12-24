/** Who is friends with whom, and who shows friends nothing. Server only. */
import { FriendshipStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';

export interface Friend {
  id: number;
  username: string;
  /** They show friends nothing (Settings, Privacy). */
  hides: boolean;
}

/** Those of the users who show friends nothing. */
export async function hiding(userIds: number[]): Promise<Set<number>> {
  const rows = await prisma.userSetting.findMany({ where: { userId: { in: userIds }, key: 'MAP_PRIVACY_GLOBAL', value: 'true' }, select: { userId: true } });
  return new Set(rows.map((s) => s.userId));
}

/** The friends who said yes, whoever of the two asked. */
export async function friendsOf(userId: number): Promise<Friend[]> {
  const who = { select: { id: true, username: true } } as const;
  const rows = await prisma.friendship.findMany({ where: { OR: [{ userId }, { friendId: userId }], status: FriendshipStatus.ACCEPTED }, select: { userId: true, user: who, friend: who } });
  const friends = rows.map((f) => (f.userId === userId ? f.friend : f.user));
  const hidden = await hiding(friends.map((f) => f.id));
  return friends.map((f) => ({ ...f, hides: hidden.has(f.id) }));
}
