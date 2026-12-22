import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { markSeen } from '@/lib/visits';

/**
 * "Mark all as seen" (#40): `{ until }` is when the page on screen was loaded
 * (unix seconds, from the server). Concerts added after that stay new: the user
 * hasn't had them on screen.
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await request.json().catch(() => null);
  const until = body?.until;
  if (!Number.isInteger(until) || until <= 0) {
    return NextResponse.json({ error: 'until must be a unix time in seconds' }, { status: 400 });
  }
  await markSeen(parseInt(session.user.id), Math.min(until, Math.floor(Date.now() / 1000)));
  return NextResponse.json({ ok: true });
}
