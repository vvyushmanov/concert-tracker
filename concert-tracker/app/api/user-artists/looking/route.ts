import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { lookingFor } from '@/lib/concertSearch/soon';

export const dynamic = 'force-dynamic';

/** GET /api/user-artists/looking: whose concerts are looked for right now for this user, or later: `{ search: Looking | null }` (#350). A page asks while it says so. */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json({ search: await lookingFor(parseInt(session.user.id)) });
}
