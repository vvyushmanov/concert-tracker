import { prisma } from '@/lib/prisma';

const KEEP_PER_USER = 100;

/** Drop a user's notifications beyond the newest 100. Call after adding one. */
export async function trimNotifications(userId: number): Promise<void> {
  const extra = await prisma.notification.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: KEEP_PER_USER,
    take: 1000, // MariaDB wants a LIMIT with an OFFSET
    select: { id: true },
  });
  if (extra.length > 0) {
    await prisma.notification.deleteMany({ where: { id: { in: extra.map((n) => n.id) } } });
  }
}
