import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { refreshingUsers } from '../../state';

export async function GET() {
  const session = await auth();
  if (!session) {
    return new Response('Unauthorized', { status: 401 });
  }

  const userId = parseInt(session.user.id);

  return NextResponse.json({ 
    isRefreshing: refreshingUsers.has(userId)
  });
}
