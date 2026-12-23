import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getConcertSongs } from '@/lib/spotify/concertSongs';

export const dynamic = 'force-dynamic';

/** What will probably be played (#17), and the user's playlist of it (#182). Asks setlist.fm for what is older than a week. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const songs = await getConcertSongs(parseInt(session.user.id), Number((await params).id) || 0);
  return songs ? NextResponse.json(songs) : NextResponse.json({ error: 'Concert not found' }, { status: 404 });
}
