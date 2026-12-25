import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { offerCalendar } from '@/lib/googleCalendar/account';

/** POST /api/settings/calendar/offer → { offer }: is this the moment to offer the calendar "Concerts" (#359)? It says yes once, and has to be shown then. */
export async function POST() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json({ offer: await offerCalendar(parseInt(session.user.id)) });
}
