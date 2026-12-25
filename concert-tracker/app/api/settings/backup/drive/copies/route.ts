import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { listCopies, NoCopy } from '@/lib/driveBackup/account';

export const dynamic = 'force-dynamic';

/** GET → `{ copies, folder }`: the copies on the user's Google Drive (#326), the newest first, and the ID of the folder this server puts them in. */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    return NextResponse.json(await listCopies(parseInt(session.user.id)));
  } catch (e) {
    if (e instanceof NoCopy) return NextResponse.json({ error: e.message }, { status: 409 });
    throw e;
  }
}
