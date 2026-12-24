import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';

/** GET /api/settings/audit?key=<part of it>&limit=<n>&offset=<n>: the latest changes an admin made, `username` says who. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') {
    return new Response('Forbidden', { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const limit = Number(searchParams.get('limit') || '50');
  const offset = Number(searchParams.get('offset') || '0');
  if (![limit, offset].every((n) => Number.isInteger(n) && n >= 0 && n < 2 ** 31)) {
    return Response.json({ error: 'limit and offset must be whole numbers' }, { status: 400 });
  }

  const key = searchParams.get('key')?.trim();
  const where = key ? { key: { contains: key } } : {};

  const logs = await prisma.settingAuditLog.findMany({
    where,
    take: limit,
    skip: offset,
    orderBy: { createdAt: 'desc' },
    include: {
      user: {
        select: { username: true, role: true }
      }
    }
  });

  const total = await prisma.settingAuditLog.count({ where });

  return Response.json({
    // An entry of the release before has no name yet
    logs: logs.map((log) => ({ ...log, username: log.username || log.user?.username || 'unknown' })),
    total,
    limit,
    offset
  });
}
