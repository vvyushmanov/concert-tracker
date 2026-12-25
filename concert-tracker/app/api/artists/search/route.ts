import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { serverToday } from '@/lib/concertDates';
import { lookingForSafely } from '@/lib/concertSearch/soon';
import { getRelevantConcerts } from '@/lib/concerts';
import { searchArtists } from '@/lib/userArtists';

export const dynamic = 'force-dynamic';

/**
 * GET /api/artists/search?q=...  — search global artists by name, annotated with
 * whether the current user already follows each (to render follow/unfollow state). Of those: `search`, whether their
 * concerts are looked for `now` or `later` (#350), and `concerts`, how many are ahead in the user's countries.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const userId = parseInt(session.user.id);

  const { searchParams } = new URL(request.url);
  const artists = await searchArtists(userId, searchParams.get('q') || '');
  const theirs = artists.filter((a) => a.following).map((a) => a.id);
  if (theirs.length === 0) return NextResponse.json({ artists });
  const search = await lookingForSafely(userId); // first: nobody is said to have none who is only just found
  const { concerts } = await getRelevantConcerts(userId, { artistIds: theirs, upcomingFrom: serverToday() });
  const of = (id: number) => ({
    search: search?.looking.some((a) => a.id === id) ? 'now' : search?.later.some((a) => a.id === id) ? 'later' : null,
    concerts: concerts.filter((c) => c.artists.some((a: { artistId: number }) => a.artistId === id)).length,
  });
  return NextResponse.json({ artists: artists.map((a) => (a.following ? { ...a, ...of(a.id) } : a)) });
}
