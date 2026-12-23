import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { dismissHint, sawHints } from '@/lib/hints';

export const dynamic = 'force-dynamic';

/**
 * PATCH /api/hints  — what the user did about suggested artists (#243).
 * Body: { seen: number[] }: they aren't announced again. Or { artistId, dismissed: boolean }: not interested, or that taken back.
 */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  const { seen, artistId, dismissed } = (await request.json().catch(() => null)) ?? {};
  if (Array.isArray(seen) && seen.length <= 1000 && seen.every((id) => Number.isInteger(id))) await sawHints(userId, seen);
  else if (Number.isInteger(artistId) && typeof dismissed === 'boolean') await dismissHint(userId, artistId, dismissed);
  else return NextResponse.json({ error: 'seen (artist ids), or artistId and dismissed (true or false), is required' }, { status: 400 });
  return NextResponse.json({ ok: true });
}
