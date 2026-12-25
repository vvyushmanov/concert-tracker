import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getAccountState, setPassword } from '@/lib/account';
import { disconnectGoogle } from '@/lib/google/disconnect';
import { LAST_WAY_IN, unlinkAccount } from '@/lib/identities';
import { signInLimit } from '@/lib/signInLimit';

export const dynamic = 'force-dynamic';

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

/** How the user can sign in (#196). */
export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  const state = await getAccountState(parseInt(session.user.id));
  return state ? NextResponse.json(state) : unauthorized();
}

/** `{ password, current }`: a new password; `current` for whoever has one. */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  const { password, current = '' } = (await request.json().catch(() => null)) ?? {};
  if (typeof password !== 'string' || typeof current !== 'string') return NextResponse.json({ error: 'password is required' }, { status: 400 });
  const userId = parseInt(session.user.id);
  const problem = await setPassword(userId, current, password, signInLimit);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  return NextResponse.json(await getAccountState(userId));
}

/** Disconnect Google, and with it the calendar "Concerts" (#237) and the copies of the backup (#326), which stay there as they are. Spotify is disconnected in its own settings: there is more to it. */
export async function DELETE() {
  const session = await auth();
  if (!session) return unauthorized();
  const userId = parseInt(session.user.id);
  if (!(await unlinkAccount(userId, 'google'))) return NextResponse.json({ error: LAST_WAY_IN }, { status: 409 });
  await disconnectGoogle(userId);
  return NextResponse.json(await getAccountState(userId));
}
