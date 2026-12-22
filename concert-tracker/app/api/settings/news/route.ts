import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { changeNewsRules, getNewsSettings } from '@/lib/newsDigest';

export const dynamic = 'force-dynamic';

/** Which new concerts the user is told about (#9), and how many of those on their list that are. */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await getNewsSettings(parseInt(session.user.id)));
}

/** The conditions to change, of `{ bell, telegram, others, countries, km }` (lib/newsRules.ts). Answers like GET. */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  const known = await changeNewsRules(userId, await request.json().catch(() => null));
  if (!known) return NextResponse.json({ error: 'These are no conditions we know' }, { status: 400 });
  return NextResponse.json(await getNewsSettings(userId));
}
