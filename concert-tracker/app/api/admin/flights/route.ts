import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { PAID_PER_DAY, PAID_PER_MONTH, paidRequests } from '@/lib/flights/limits';
import { flightsEnabled } from '@/lib/flights/rules';

export const dynamic = 'force-dynamic';

/** How the flight sources are doing (#39), for the admin settings: pauses, and requests used of the paid one. */
export async function GET() {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const [used, pauses] = await Promise.all([
    paidRequests(),
    prisma.providerCooldown.findMany({ where: { provider: { in: ['aviasales', 'ignav'] }, nextAttemptAt: { gt: Math.floor(Date.now() / 1000) } } }),
  ]);
  return NextResponse.json({
    enabled: flightsEnabled(),
    paid: { ...used, perDay: PAID_PER_DAY, perMonth: PAID_PER_MONTH },
    pauses: pauses.map((p) => ({ source: p.provider, until: p.nextAttemptAt, reason: p.reason })),
  });
}
