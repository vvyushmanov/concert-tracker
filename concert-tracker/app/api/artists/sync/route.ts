import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { syncArtists } from '@/lib/artistSync';

export const dynamic = 'force-dynamic';

/**
 * POST /api/artists/sync
 * Refresh the current user's followed artists from their Last.fm top artists
 * (decoupled from concert scraping). Answers when it is done, two minutes at most;
 * 409 while another sync of the same user runs.
 */
export async function POST() {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { status, body } = await syncArtists(parseInt(session.user.id));
  return NextResponse.json(body, { status });
}
