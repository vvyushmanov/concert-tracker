import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { idFrom, jsonFrom } from '@/lib/requestInput';

/** What the bell shows. The Notifications page asks for `?all=1`: every one there is (at most 100, lib/notifications.ts). */
const LATEST = 20;

// GET /api/notifications - List user's notifications
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  const userId = parseInt(session.user.id);
  
  // Get unread count
  const unreadCount = await prisma.notification.count({
    where: { userId, read: false, inApp: true }
  });
  
  const notifications = await prisma.notification.findMany({
    where: { userId, inApp: true },
    include: {
      fromUser: { select: { id: true, username: true } }
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(new URL(request.url).searchParams.has('all') ? {} : { take: LATEST })
  });
  
  // One the user deleted has no page any more
  const trips = new Set((await prisma.trip.findMany({
    where: { userId, deletedAt: null, id: { in: notifications.flatMap((n) => n.tripId ?? []) } }, select: { id: true }
  })).map((t) => t.id));

  return NextResponse.json({
    unreadCount,
    notifications: notifications.map(n => ({
      id: n.id,
      type: n.type,
      message: n.message,
      read: n.read,
      createdAt: n.createdAt,
      fromUser: n.fromUser,
      concertId: n.concertId,
      tripId: n.tripId !== null && trips.has(n.tripId) ? n.tripId : null
    }))
  });
}

// PATCH /api/notifications - Mark notification(s) as read
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  const userId = parseInt(session.user.id);
  const { notificationIds, markAllRead, upTo } = (await jsonFrom(request)) ?? {};
  
  if (markAllRead) {
    // Mark all as read, or all up to the newest one the user sees
    const newest = upTo === undefined ? undefined : idFrom(upTo);
    if (newest === null) {
      return NextResponse.json({ error: 'upTo must be the number of a notification' }, { status: 400 });
    }
    await prisma.notification.updateMany({
      where: { userId, read: false, inApp: true, id: { lte: newest } }, // one for Telegram only may still come here, unread
      data: { read: true }
    });
    return NextResponse.json({ message: 'All notifications marked as read' });
  }
  
  if (!Array.isArray(notificationIds) || !notificationIds.every((id) => typeof id === 'number' && idFrom(id) !== null)) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }
  
  // Mark specific notifications as read
  await prisma.notification.updateMany({
    where: {
      id: { in: notificationIds },
      userId // Security: only mark user's own notifications
    },
    data: { read: true }
  });
  
  return NextResponse.json({ message: 'Notifications marked as read' });
}
