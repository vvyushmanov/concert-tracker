import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';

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
  
  return NextResponse.json({
    unreadCount,
    notifications: notifications.map(n => ({
      id: n.id,
      type: n.type,
      message: n.message,
      read: n.read,
      createdAt: n.createdAt,
      fromUser: n.fromUser,
      concertId: n.concertId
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
  const { notificationIds, markAllRead, upTo } = await request.json();
  
  if (markAllRead) {
    // Mark all as read, or all up to the newest one the user sees
    if (upTo !== undefined && !Number.isInteger(upTo)) {
      return NextResponse.json({ error: 'upTo must be the number of a notification' }, { status: 400 });
    }
    await prisma.notification.updateMany({
      where: { userId, read: false, inApp: true, id: { lte: upTo } }, // one for Telegram only may still come here, unread
      data: { read: true }
    });
    return NextResponse.json({ message: 'All notifications marked as read' });
  }
  
  if (!notificationIds || !Array.isArray(notificationIds)) {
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
