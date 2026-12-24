import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { trimNotifications } from '@/lib/notifications';
import { retryWrite } from '@/lib/retryWrite';
import { FriendshipStatus, NotificationType } from '@prisma/client';

// [id] is always the number of a friend request, never of a user: both count from 1 (#283).
// To unfriend somebody: DELETE /api/friends?userId=…

// PATCH /api/friends/[id] - Accept or decline friend request
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  const { id } = await params;
  const userId = parseInt(session.user.id);
  const friendshipId = Number(id);
  if (!Number.isInteger(friendshipId)) {
    return NextResponse.json({ error: 'Invalid request ID' }, { status: 400 });
  }
  const action = (await request.json().catch(() => null))?.action; // 'accept' or 'decline'
  
  // Get current user's username (fallback if not in session)
  let currentUsername = session.user.username;
  if (!currentUsername) {
    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true }
    });
    currentUsername = currentUser?.username || 'Someone';
  }
  
  if (!['accept', 'decline'].includes(action)) {
    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  }
  
  // Find friendship
  const friendship = await prisma.friendship.findUnique({
    where: { id: friendshipId },
    include: {
      user: { select: { username: true } },
      friend: { select: { username: true } }
    }
  });
  
  if (!friendship) {
    return NextResponse.json({ error: 'Friend request not found' }, { status: 404 });
  }
  
  // Only the recipient (friendId) can accept/decline
  if (friendship.friendId !== userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }
  
  if (friendship.status !== FriendshipStatus.PENDING) {
    return NextResponse.json({ error: 'Request already processed' }, { status: 400 });
  }
  
  // It may be answered in another tab, or taken back, at this very moment: only an open one is written.
  const open = { id: friendshipId, status: FriendshipStatus.PENDING };
  const now = Math.floor(Date.now() / 1000);
  
  if (action === 'accept') {
    // Accept friend request, and tell the requester
    const accepted = await retryWrite(() => prisma.$transaction(async (tx) => {
      const { count } = await tx.friendship.updateMany({
        where: open,
        data: { status: FriendshipStatus.ACCEPTED, updatedAt: now }
      });
      if (count === 0) return false;
      await tx.notification.create({
        data: {
          userId: friendship.userId,
          type: NotificationType.FRIEND_ACCEPTED,
          fromUserId: userId,
          message: `${currentUsername} accepted your friend request`,
          createdAt: now
        }
      });
      return true;
    }));
    if (!accepted) return NextResponse.json({ error: 'Friend request not found' }, { status: 404 });
    
    // Clean up old notifications
    await trimNotifications(friendship.userId);
    
    return NextResponse.json({ message: 'Friend request accepted' });
  } else {
    // Decline friend request (just delete it)
    const { count } = await retryWrite(() => prisma.friendship.deleteMany({ where: open }));
    if (count === 0) return NextResponse.json({ error: 'Friend request not found' }, { status: 404 });
    
    return NextResponse.json({ message: 'Friend request declined' });
  }
}

// DELETE /api/friends/[id] - Cancel a request the user has sent. 404 if it has been answered in the meantime
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  const id = Number((await params).id);
  if (!Number.isInteger(id)) {
    return NextResponse.json({ error: 'Invalid request ID' }, { status: 400 });
  }
  
  const { count } = await prisma.friendship.deleteMany({
    where: { id, userId: parseInt(session.user.id), status: FriendshipStatus.PENDING }
  });
  return count > 0
    ? NextResponse.json({ message: 'Friend request cancelled' })
    : NextResponse.json({ error: 'Friend request not found' }, { status: 404 });
}
