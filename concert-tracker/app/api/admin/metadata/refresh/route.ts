import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { globalRefresh } from '../../../state';
import { jobTag } from '@/lib/jobLog';
import { runJob } from '@/lib/jobRuns';

/**
 * Admin-only GLOBAL metadata refresh: enriches ALL artists (MBID + images) with
 * no user filter. Runs scripts/fetch_metadata.py without --user-id. Long-running
 * (MusicBrainz is rate-limited), so it runs in the background; poll GET for status.
 */
export async function POST() {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  }
  if (globalRefresh.running) {
    return NextResponse.json({ error: 'A global metadata refresh is already running' }, { status: 409 });
  }

  globalRefresh.running = true;
  globalRefresh.startTime = Date.now();
  void runJob('fetch_metadata.py', ['--no-color-log'], { job: 'metadata', startedBy: 'user', tag: jobTag('metadata-global') })
    .finally(() => { globalRefresh.running = false; });

  return NextResponse.json({ success: true, message: 'Global metadata refresh started for all artists.' });
}

export async function GET() {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  }
  return NextResponse.json({
    isRefreshing: globalRefresh.running,
    startTime: globalRefresh.startTime || null,
  });
}
