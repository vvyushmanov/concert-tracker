import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { disconnectCalendar, getCalendarState, lookAgain } from '@/lib/googleCalendar/account';

export const dynamic = 'force-dynamic';

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

/** The user's calendar "Concerts" in Google Calendar (#237). It is switched on by the way to Google: /api/google/connect?to=calendar. */
export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  return NextResponse.json(await getCalendarState(parseInt(session.user.id)));
}

/** Look at it now: after trouble, or to make it again after it was deleted there. */
export async function POST() {
  const session = await auth();
  if (!session) return unauthorized();
  const userId = parseInt(session.user.id);
  await lookAgain(userId);
  return NextResponse.json(await getCalendarState(userId));
}

/** Switch it off. `?calendar=1`: and delete the calendar at Google. */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  const userId = parseInt(session.user.id);
  const problem = await disconnectCalendar(userId, new URL(request.url).searchParams.get('calendar') === '1' ? 'delete' : 'keep');
  if (problem) return NextResponse.json({ error: problem }, { status: 502 });
  return NextResponse.json(await getCalendarState(userId));
}
