import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { BY_HAND_PER_DAY, BY_HAND_PER_MONTH, DAYS_PER_DAY, DAYS_PER_MONTH, PAID_PER_DAY, PAID_PER_MONTH, paidRequests, requestsByHand, requestsForDays } from '@/lib/flights/limits';
import { flightsEnabled, searchEnabled } from '@/lib/flights/rules';

export const dynamic = 'force-dynamic';

/** How the flight sources are doing (#39), for the admin settings: pauses, and requests used of the paid one. */
export async function GET() {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const [used, byHand, days, pauses] = await Promise.all([
    paidRequests(),
    requestsByHand(),
    requestsForDays(),
    prisma.providerCooldown.findMany({ where: { provider: { in: ['aviasales', 'ignav'] }, nextAttemptAt: { gt: Math.floor(Date.now() / 1000) } } }),
  ]);
  return NextResponse.json({
    enabled: flightsEnabled(),
    byHandEnabled: searchEnabled(),
    paid: { ...used, perDay: PAID_PER_DAY, perMonth: PAID_PER_MONTH },
    byHand: { ...byHand, perDay: BY_HAND_PER_DAY, perMonth: BY_HAND_PER_MONTH },
    days: { ...days, perDay: DAYS_PER_DAY, perMonth: DAYS_PER_MONTH },
    pauses: pauses.map((p) => ({ source: p.provider, until: p.nextAttemptAt, reason: p.reason })),
  });
}
