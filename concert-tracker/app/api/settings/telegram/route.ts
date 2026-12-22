import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { disconnect, getTelegramState, readMessages, startConnecting } from '@/lib/telegramChat';

export const dynamic = 'force-dynamic';

/** Whether the user's Telegram is connected (#9). While they have an unused link, this looks for their code. */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  const state = await getTelegramState(userId);
  if (!state.available || !state.waiting) return NextResponse.json(state);
  await readMessages();
  return NextResponse.json(await getTelegramState(userId));
}

/** A link with a one-time code: `{ url }`. Opening it and pressing Start connects that account. */
export async function POST() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const link = await startConnecting(parseInt(session.user.id));
  return link ? NextResponse.json(link) : NextResponse.json({ error: "Telegram doesn't answer" }, { status: 503 });
}

/** Forget the chat. */
export async function DELETE() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  await disconnect(userId);
  return NextResponse.json(await getTelegramState(userId));
}
