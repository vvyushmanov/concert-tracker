import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { lookForImageAgain } from '@/lib/metadataJobs';

/** Admin only, since Spotify's quota is everybody's: ask all sources of images about this artist again (NewImage). Takes seconds. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if ((await auth())?.user.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  const { id } = await params;
  const image = /^\d{1,9}$/.test(id) ? await lookForImageAgain(Number(id)) : null;
  return image ? NextResponse.json(image) : NextResponse.json({ error: 'No such artist' }, { status: 404 });
}
