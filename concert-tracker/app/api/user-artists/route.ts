import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { searchSoon } from '@/lib/concertSearch/soon';
import { followArtist, setFavorite, unfollowArtist } from '@/lib/userArtists';
import { enrichArtistMetadata } from '@/lib/metadataJobs';
import { recountPlays } from '@/lib/spotify/count';

export const dynamic = 'force-dynamic';

/**
 * POST /api/user-artists  — follow an artist for the current user.
 * Body: { artistId: number } OR { name: string } (creates the Artist if new).
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const userId = parseInt(session.user.id);

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const result = await followArtist(userId, { artistId: body.artistId, name: body.name });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  // What the user listened to before they followed
  await recountPlays(userId).catch((e) => console.error(`[job=spotify] user ${userId}: not counted:`, e));
  // Auto-enrich brand-new artists (MBID + image) so they don't sit metadata-less.
  if (result.created) {
    enrichArtistMetadata(result.artist.id);
  }
  void searchSoon(); // their concerts, if nobody was asked about them yet
  return NextResponse.json({ following: true, artist: result.artist, created: result.created });
}

/**
 * PATCH /api/user-artists  — mark followed artists as favorites, or take the mark off.
 * Body: { artistIds: number[], favorite: boolean }. `updated` says how many of them the user follows.
 */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  const ids: unknown = body?.artistIds;
  if (!Array.isArray(ids) || !ids.every((id) => Number.isInteger(id)) || typeof body.favorite !== 'boolean') {
    return NextResponse.json({ error: 'artistIds (numbers) and favorite (true or false) are required' }, { status: 400 });
  }
  return NextResponse.json({ updated: await setFavorite(parseInt(session.user.id), ids, body.favorite) });
}

/**
 * DELETE /api/user-artists?artistId=123  — unfollow an artist.
 * (Also accepts { artistId } in a JSON body.)
 */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const userId = parseInt(session.user.id);

  const { searchParams } = new URL(request.url);
  let artistId: number | null = searchParams.get('artistId') ? parseInt(searchParams.get('artistId')!) : null;
  if (!artistId) {
    try {
      const body = await request.json();
      if (body.artistId) artistId = parseInt(String(body.artistId));
    } catch {
      /* no body */
    }
  }
  if (!artistId || isNaN(artistId)) {
    return NextResponse.json({ error: 'artistId is required' }, { status: 400 });
  }

  await unfollowArtist(userId, artistId);
  return NextResponse.json({ following: false });
}
