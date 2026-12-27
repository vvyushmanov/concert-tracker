import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { judge, type Word } from '@/lib/concertSearch/judge';
import { checkDelisted } from '@/lib/delisted';

const WORDS: unknown[] = ['right', 'wrong', null] satisfies (Word | null)[];

/**
 * Admin only: is a concert that the search has found right? `{ "judged": "right" | "wrong" | null, "why": "…" }`, null
 * takes it back. A wrong one is no longer listed, and stays so whatever its page says.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if ((await auth())?.user.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  const id = Number((await params).id);
  const body = await request.json().catch(() => null) as { judged?: unknown; why?: unknown } | null;
  if (!Number.isSafeInteger(id) || id > 2 ** 31 - 1 || !body || !WORDS.includes(body.judged) || !['string', 'undefined'].includes(typeof body.why)) {
    return NextResponse.json({ error: 'Body must be {"judged": "right" | "wrong" | null, "why": "…"}' }, { status: 400 });
  }
  const done = await judge(id, body.judged as Word | null, (body.why as string | undefined)?.trim() || null, Math.floor(Date.now() / 1000));
  if (!done) return NextResponse.json({ error: 'There is no such concert any more.' }, { status: 404 });
  if (done.isStored) void checkDelisted().catch((e) => console.error('[delisted]', e)); // else within the minute
  return NextResponse.json({ judged: body.judged });
}
