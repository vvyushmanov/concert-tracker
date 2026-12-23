import { randomBytes } from 'crypto';
import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { publicOrigin } from '@/lib/publicUrl';
import { CALLBACK, SCOPES, spotifyApp } from '@/lib/spotify/account';
import { authorizeUrl } from '@/lib/spotify/api';

export const dynamic = 'force-dynamic';

/** Sends the user to Spotify to allow it (#165). They come back to ../callback. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const app = await spotifyApp();
  if (!app) return NextResponse.json({ error: 'This server has no Spotify app' }, { status: 404 });

  const origin = publicOrigin(request.headers);
  // Whose yes comes back: this browser's, and this user's.
  const state = `${session.user.id}.${randomBytes(24).toString('base64url')}`;
  const response = NextResponse.redirect(authorizeUrl(app, SCOPES, origin + CALLBACK, state), 303);
  response.cookies.set('spotify-state', state, { httpOnly: true, sameSite: 'lax', secure: origin.startsWith('https:'), path: CALLBACK, maxAge: 600 });
  return response;
}
