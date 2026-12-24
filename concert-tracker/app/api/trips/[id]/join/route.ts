import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { kickFlights } from '@/lib/flights/job';
import { joinTrip } from '@/lib/trips/friends';

/** Joins the trip a friend shows (#221) → `{ id, marked }`: the user's own copy of it, and so many concerts became Interested. */
export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const [session, { id }] = [await auth(), await params];
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const joined = /^\d{1,9}$/.test(id) ? await joinTrip(parseInt(session.user.id), Number(id)) : null;
  // Also when there is such a trip: of one that isn't shown to them nobody learns that it exists
  if (!joined) return NextResponse.json({ error: 'Trip not found' }, { status: 404 });
  kickFlights();
  return NextResponse.json(joined);
}
