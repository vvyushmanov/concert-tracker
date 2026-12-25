import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { lookUpArtist } from '@/lib/artistLookup';

export const dynamic = 'force-dynamic';

/**
 * GET /api/artists/lookup?name=...  — whom that name may mean, as MusicBrainz knows them (#350), before a new artist is
 * added under it. Answers { isBusy, isSure, choices: [{ mbid, name, about, following }] }: POST /api/user-artists takes the
 * MBID of one. `isSure`: it is the first. `isBusy`: there was no answer. Neither, and no choices: nobody is called that.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const name = (new URL(request.url).searchParams.get('name') ?? '').trim();
  if (!name || name.length > 255) {
    return NextResponse.json({ error: 'name is required, up to 255 characters' }, { status: 400 });
  }
  return NextResponse.json(await lookUpArtist(parseInt(session.user.id), name));
}
