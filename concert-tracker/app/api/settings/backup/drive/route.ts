import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { copyNow, getDriveState, switchDriveOff } from '@/lib/driveBackup/account';

export const dynamic = 'force-dynamic';

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

/** The copy of the user's backup on their Google Drive (#326), a DriveState. It is switched on by the way to Google: /api/google/connect?to=drive. */
export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  return NextResponse.json(await getDriveState(parseInt(session.user.id)));
}

/** Copy it now, if something has changed. */
export async function POST() {
  const session = await auth();
  if (!session) return unauthorized();
  const userId = parseInt(session.user.id);
  await copyNow(userId);
  return NextResponse.json(await getDriveState(userId));
}

/** Switch it off. The copies stay there. */
export async function DELETE() {
  const session = await auth();
  if (!session) return unauthorized();
  const userId = parseInt(session.user.id);
  await switchDriveOff(userId);
  return NextResponse.json(await getDriveState(userId));
}
