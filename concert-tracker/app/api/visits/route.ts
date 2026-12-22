import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { recordPageLoad } from '@/lib/visits';

/**
 * The browser reports that it shows the concerts page (#40): `{ loadedAt }` is
 * the server's time of that render (unix seconds). A report and not a side
 * effect of the render: a prefetched link renders the page too.
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await request.json().catch(() => null);
  const loadedAt = body?.loadedAt;
  if (!Number.isInteger(loadedAt) || loadedAt <= 0) {
    return NextResponse.json({ error: 'loadedAt must be a unix time in seconds' }, { status: 400 });
  }
  await recordPageLoad(parseInt(session.user.id), Math.min(loadedAt, Math.floor(Date.now() / 1000)));
  return NextResponse.json({ ok: true });
}
