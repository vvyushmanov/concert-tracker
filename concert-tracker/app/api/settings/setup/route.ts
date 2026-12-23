import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { endSetup, setSetup } from '@/lib/setup';
import { isStep } from '@/lib/setupSteps';

/** PATCH /api/settings/setup { step }: where the user is in the setup (#198), for when they come back. */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const step = (await request.json().catch(() => null))?.step;
  if (!isStep(step)) return NextResponse.json({ error: 'No such step' }, { status: 400 });
  await setSetup(parseInt(session.user.id), step, Math.floor(Date.now() / 1000));
  return NextResponse.json({ step });
}

/** DELETE /api/settings/setup: done, or skipped. It doesn't open again. */
export async function DELETE() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  await endSetup(parseInt(session.user.id));
  return NextResponse.json({ step: null });
}
