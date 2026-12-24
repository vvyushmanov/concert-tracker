import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { parseConcertId } from '@/lib/concertDetail';
import { getTripTeaser } from '@/lib/trips/teaser';

export const dynamic = 'force-dynamic';

/** The trip one could make around this concert (#216), in a few numbers. The plan itself is /trips/plan. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await getTripTeaser(parseInt(session.user.id), parseConcertId((await params).id) ?? 0));
}
