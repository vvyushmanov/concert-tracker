import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { kickFlights } from '@/lib/flights/job';
import { parseTickets } from '@/lib/trips/tickets';
import { parseName, parsePlan, saveTrip } from '@/lib/trips/saved';

/** Saves a plan (#217): `{ name, plan }`, the plan as in the address of its page, and `tickets`, what is chosen for its ways. → `{ id, marked }`: so many concerts became Interested. */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const [name, plan] = [parseName(body?.name), parsePlan(body?.plan)];
  if (!name || !plan || plan.picks.length === 0) return NextResponse.json({ error: 'A trip needs a name, days and a concert' }, { status: 400 });
  const tickets = parseTickets(body.tickets ?? []);
  if (!tickets) return NextResponse.json({ error: 'These are no tickets' }, { status: 400 });
  const saved = await saveTrip(parseInt(session.user.id), name, plan, tickets);
  if (!saved) return NextResponse.json({ error: 'These concerts are gone' }, { status: 404 });
  kickFlights(); // a saved concert gets a live flight price
  return NextResponse.json(saved, { status: 201 });
}
