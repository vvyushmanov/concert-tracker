import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { parseTurnedDown, takeBack, turnDown } from '@/lib/trips/suggestions';

/** A suggested week the user doesn't want (#218): `{ back, known }`, its last day and all of their concerts on its days → `{ id }`. */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const week = parseTurnedDown(await request.json().catch(() => null));
  if (!week) return NextResponse.json({ error: 'back (a day) and known (concert ids) are required' }, { status: 400 });
  return NextResponse.json({ id: await turnDown(parseInt(session.user.id), week) }, { status: 201 });
}

/** `?id=`: that taken back. */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = Number(new URL(request.url).searchParams.get('id'));
  if (!Number.isInteger(id) || id < 1 || id >= 2 ** 31) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  await takeBack(parseInt(session.user.id), id);
  return NextResponse.json({});
}
