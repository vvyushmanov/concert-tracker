import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { idFrom } from '@/lib/requestInput';

// DELETE /api/notifications/[id] - Delete specific notification
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  
  const { id } = await params;
  const userId = parseInt(session.user.id);
  const notificationId = idFrom(id);
  if (notificationId === null) {
    return NextResponse.json({ error: 'Invalid notification ID' }, { status: 400 });
  }

  // Find notification
  const notification = await prisma.notification.findUnique({
    where: { id: notificationId }
  });
  
  if (!notification) {
    return NextResponse.json({ error: 'Notification not found' }, { status: 404 });
  }
  
  // Security: only delete own notifications
  if (notification.userId !== userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }
  
  if (notification.telegramAt !== null || notification.telegramTries > 0) {
    // Telegram has the same message, or gets it, and its link opens this row: only the bell lets go of it.
    await prisma.notification.updateMany({ where: { id: notificationId }, data: { inApp: false } });
    return NextResponse.json({ message: 'Notification deleted' });
  }

  // Many: a second click may have deleted it by now, and that is fine.
  await prisma.notification.deleteMany({
    where: { id: notificationId, userId }
  });
  
  return NextResponse.json({ message: 'Notification deleted' });
}
