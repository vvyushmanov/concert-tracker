import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { trimNotifications } from '@/lib/notifications';
import { retryWrite } from '@/lib/retryWrite';
import { dayWindowWhere } from '@/lib/concerts';
import { serverToday } from '@/lib/concertDates';
import { FriendshipStatus, NotificationType } from '@prisma/client';

/** The friendship of two users, whoever of them asked. */
const between = (a: number, b: number) => ({ OR: [{ userId: a, friendId: b }, { userId: b, friendId: a }] });

// GET /api/friends - List all accepted friends with stats
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  const userId = parseInt(session.user.id);
  
  // Get friendships where status is ACCEPTED
  const friendships = await prisma.friendship.findMany({
    where: {
      OR: [
        { userId, status: FriendshipStatus.ACCEPTED },
        { friendId: userId, status: FriendshipStatus.ACCEPTED }
      ]
    },
    include: {
      user: { select: { id: true, username: true } },
      friend: { select: { id: true, username: true } }
    }
  });
  
  // Extract friend user objects
  const friendUsers = friendships.map(f => 
    f.userId === userId ? f.friend : f.user
  );
  
  // Who shows friends none of their concerts
  const hidden = new Set(
    (await prisma.userSetting.findMany({
      where: { userId: { in: friendUsers.map((f) => f.id) }, key: 'MAP_PRIVACY_GLOBAL', value: 'true' },
      select: { userId: true }
    })).map((s) => s.userId)
  );
  
  // Get stats for each friend
  const friendsWithStats = await Promise.all(
    friendUsers.map(async (friend) => {
      
      // UserConcert is now pure user-state: only count concerts the friend has
      // saved, as interested or going (legacy materialized rows have status NONE
      // and must not inflate these stats), and shows to friends, as the map does.
      // totalArtists = followed artists.
      const shown = { userId: friend.id, status: { not: 'NONE' as const }, isPrivate: false };
      const [totalConcerts, totalArtists, upcomingConcerts] = await Promise.all([
        hidden.has(friend.id) ? 0 : prisma.userConcert.count({ where: shown }),
        prisma.userArtist.count({ where: { userId: friend.id } }),
        hidden.has(friend.id) ? 0 : prisma.userConcert.count({
          where: {
            ...shown,
            // Upcoming by concert day, not by the current instant. A server-side
            // count can't know the viewer's zone: use the UTC day (lib/concertDates.ts).
            concert: dayWindowWhere(serverToday())
          }
        })
      ]);
      
      return {
        id: friend.id,
        username: friend.username,
        stats: {
          totalConcerts,
          totalArtists,
          upcomingConcerts
        }
      };
    })
  );
  
  // Sort alphabetically by username
  friendsWithStats.sort((a, b) => a.username.localeCompare(b.username));
  
  return NextResponse.json({ friends: friendsWithStats });
}

// POST /api/friends - Send friend request by username
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  const userId = parseInt(session.user.id);
  const username = (await request.json().catch(() => null))?.username;
  
  // Get current user's username (fallback if not in session)
  let currentUsername = session.user.username;
  if (!currentUsername) {
    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true }
    });
    currentUsername = currentUser?.username || 'Someone';
  }
  
  if (typeof username !== 'string' || !username) {
    return NextResponse.json({ error: 'Username required' }, { status: 400 });
  }
  
  // Find target user
  const targetUser = await prisma.user.findUnique({
    where: { username }
  });
  
  if (!targetUser) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 });
  }
  
  if (targetUser.id === userId) {
    return NextResponse.json({ error: 'Cannot friend yourself' }, { status: 400 });
  }
  
  // Check friend limit (500)
  const friendCount = await prisma.friendship.count({
    where: {
      OR: [
        { userId, status: FriendshipStatus.ACCEPTED },
        { friendId: userId, status: FriendshipStatus.ACCEPTED }
      ]
    }
  });
  
  if (friendCount >= 500) {
    return NextResponse.json({ error: 'Friend limit reached (500)' }, { status: 400 });
  }
  
  // The table knows a friendship as unique in one direction only, so two who ask each other at the same
  // moment would both stay pending. Both users' rows are locked, in the same order whoever asks: the
  // second waits, and finds the first one's request. A request sent twice finds itself the same way.
  const now = Math.floor(Date.now() / 1000);
  const outcome = await retryWrite(() => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM User WHERE id IN (${userId}, ${targetUser.id}) ORDER BY id FOR UPDATE`;
    const existing = await tx.friendship.findFirst({ where: between(userId, targetUser.id) });
    if (existing?.status === FriendshipStatus.ACCEPTED) return 'friends';
    if (existing?.userId === userId) return 'sent';
    
    if (existing) {
      // The other one has asked already: friends at once, and both are told
      await tx.friendship.update({
        where: { id: existing.id },
        data: { status: FriendshipStatus.ACCEPTED, updatedAt: now }
      });
      await tx.notification.createMany({
        data: [
          {
            userId,
            type: NotificationType.FRIEND_ACCEPTED,
            fromUserId: targetUser.id,
            message: `${targetUser.username} accepted your friend request`,
            createdAt: now
          },
          {
            userId: targetUser.id,
            type: NotificationType.FRIEND_ACCEPTED,
            fromUserId: userId,
            message: `${currentUsername} accepted your friend request`,
            createdAt: now
          }
        ]
      });
      return 'accepted';
    }
    
    await tx.friendship.create({
      data: {
        userId,
        friendId: targetUser.id,
        status: FriendshipStatus.PENDING,
        createdAt: now,
        updatedAt: now
      }
    });
    await tx.notification.create({
      data: {
        userId: targetUser.id,
        type: NotificationType.FRIEND_REQUEST,
        fromUserId: userId,
        message: `${currentUsername} sent you a friend request`,
        createdAt: now
      }
    });
    return 'asked';
  }));
  
  if (outcome === 'friends') return NextResponse.json({ error: 'Already friends' }, { status: 400 });
  if (outcome === 'sent') return NextResponse.json({ error: 'Friend request already sent' }, { status: 400 });
  
  // Clean up old notifications (keep last 100 per user)
  await trimNotifications(targetUser.id);
  if (outcome === 'accepted') {
    await trimNotifications(userId);
    return NextResponse.json({ message: 'Friend request auto-accepted', autoAccepted: true });
  }
  return NextResponse.json({ message: 'Friend request sent' });
}

// DELETE /api/friends?userId=123 - Unfriend. The number is the friend's; a request is cancelled in [id]/route.ts
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  const friendId = Number(new URL(request.url).searchParams.get('userId') || NaN);
  if (!Number.isInteger(friendId)) {
    return NextResponse.json({ error: 'userId required' }, { status: 400 });
  }
  
  const { count } = await prisma.friendship.deleteMany({
    where: { ...between(parseInt(session.user.id), friendId), status: FriendshipStatus.ACCEPTED }
  });
  return count > 0
    ? NextResponse.json({ message: 'Friend removed' })
    : NextResponse.json({ error: 'Friend not found' }, { status: 404 });
}
