import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import { auth } from '@/auth';
import { metadataRefreshState } from '../../state';
import { forwardJob, jobTag, logJobExit } from '@/lib/jobLog';

export async function POST() {
  const session = await auth();
  if (!session) {
    return new Response('Unauthorized', { status: 401 });
  }

  const userId = parseInt(session.user.id);

  // Check if user already has a refresh running
  if (metadataRefreshState.has(userId)) {
    return NextResponse.json({ 
      error: 'You already have a metadata refresh in progress' 
    }, { status: 409 });
  }

  try {
    const pythonScript = '/app/scripts/fetch_metadata.py';
    
    // Execute with user ID and refresh-playcounts flag
    const process = spawn('python3', [
      '-u', 
      pythonScript, 
      '--user-id', userId.toString(),
      '--refresh-playcounts'
    ], {
      cwd: '/app/scripts',
    });

    // Track user's refresh
    metadataRefreshState.set(userId, {
      isRefreshing: true,
      process,
      startTime: Date.now()
    });

    const tag = jobTag('metadata-user', `u${userId}`);
    forwardJob(process, tag);
    process.on('close', (code: number) => {
      logJobExit(tag, code);
      metadataRefreshState.delete(userId);
    });

    process.on('error', (error: Error) => {
      console.error(`[job=metadata-user id=u${userId}] spawn error:`, error);
      metadataRefreshState.delete(userId);
    });

    return NextResponse.json({ 
      success: true, 
      message: 'Metadata refresh started with your Last.fm credentials'
    });

  } catch (error) {
    console.error('Metadata refresh error:', error);
    metadataRefreshState.delete(userId);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
