import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { refreshingUsers } from '../../state';
import { jobTag } from '@/lib/jobLog';
import { runJob } from '@/lib/runScript';
import { recountPlays } from '@/lib/spotify/count';

export async function POST() {
  const session = await auth();
  if (!session) {
    return new Response('Unauthorized', { status: 401 });
  }

  const userId = parseInt(session.user.id);

  // Check if user already has a refresh running
  if (refreshingUsers.has(userId)) {
    return NextResponse.json({ 
      error: 'You already have a metadata refresh in progress' 
    }, { status: 409 });
  }

  refreshingUsers.add(userId);
  void runJob('fetch_metadata.py', ['--user-id', String(userId), '--refresh-playcounts'], { tag: jobTag('metadata-user', `u${userId}`) })
    // Last.fm's new numbers may hold what Spotify had added to the old ones.
    .then(() => recountPlays(userId))
    .catch((e) => console.error(`[job=spotify] user ${userId}: not counted:`, e))
    .finally(() => refreshingUsers.delete(userId));

  return NextResponse.json({ 
    success: true, 
    message: 'Metadata refresh started with your Last.fm credentials'
  });
}
