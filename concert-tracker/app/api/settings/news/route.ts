import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getNewsSettings, setNewsRules } from '@/lib/newsDigest';
import { parseNewsRules } from '@/lib/newsRules';

export const dynamic = 'force-dynamic';

/** Which new concerts the user is told about (#9), and how many of those on their list that are. */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await getNewsSettings(parseInt(session.user.id)));
}

/** All the conditions at once: `{ bell, others, countries, km }` (lib/newsRules.ts). Answers like GET. */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  const rules = parseNewsRules(await request.json().catch(() => null));
  if (!rules) return NextResponse.json({ error: 'These are no conditions we know' }, { status: 400 });
  await setNewsRules(userId, rules);
  return NextResponse.json(await getNewsSettings(userId));
}
