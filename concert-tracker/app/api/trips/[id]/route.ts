import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { kickFlights } from '@/lib/flights/job';
import { idFrom } from '@/lib/requestInput';
import { showTrip } from '@/lib/trips/friends';
import { parseStays } from '@/lib/trips/stays';
import { parseTickets } from '@/lib/trips/tickets';
import { changePlan, changeTells, deleteTrip, describeTrip, parseName, parseNotes, parsePlan, parseTells, restoreTrip, turnDownConcert } from '@/lib/trips/saved';

type Params = { params: Promise<{ id: string }> };
const no = (error: string, status: number) => NextResponse.json({ error }, { status });
/** Of somebody else's trip nobody learns that it exists. */
const none = () => no('Trip not found', 404);

async function whose({ params }: Params) {
  const [session, { id }] = [await auth(), await params];
  return { userId: session && parseInt(session.user.id), id: /^\d{1,9}$/.test(id) ? Number(id) : 0 };
}

/**
 * One change of a saved trip (#217): `{ plan, version }` (what it was made from; 409 when another device
 * changed it since), with `tickets` when what is chosen for its ways is another, too (#358), and `stays` for what was paid for housing (#391), `{ name }`, `{ notes }`, `{ deleted: false }` to undo a
 * deletion; what to tell the user about it (#220), `{ tell: { visa: false } }`, and a concert they don't want in
 * it, `{ turnDown: 17 }`; whether friends see it (#221), `{ shown: true }`.
 */
export async function PATCH(request: Request, params: Params) {
  const { userId, id } = await whose(params);
  if (!userId) return no('Unauthorized', 401);
  const body = (await request.json().catch(() => null)) ?? {};
  if (body.deleted === false) return (await restoreTrip(userId, id)) ? NextResponse.json({}) : none();
  if (body.plan !== undefined) {
    const plan = parsePlan(body.plan);
    if (!plan || !Number.isInteger(body.version)) return no('A plan needs days, and the version it was made from', 400);
    const tickets = body.tickets === undefined ? undefined : parseTickets(body.tickets);
    if (tickets === null) return no('These are no tickets', 400);
    const stays = body.stays === undefined ? undefined : parseStays(body.stays);
    if (stays === null) return no('These are no prices of housing', 400);
    const version = await changePlan(userId, id, body.version, plan, tickets, stays);
    if (version === 'gone') return none();
    if (version === 'changed') return no('The trip was changed elsewhere', 409);
    kickFlights();
    return NextResponse.json({ version });
  }
  if (body.tell !== undefined) {
    const tells = parseTells(body.tell);
    if (!tells) return no('Send which reminders are on or off', 400);
    return (await changeTells(userId, id, tells)) ? NextResponse.json({}) : none();
  }
  if (body.turnDown !== undefined) {
    const concert = idFrom(body.turnDown);
    if (concert === null) return no('Send the number of a concert', 400);
    return (await turnDownConcert(userId, id, concert)) ? NextResponse.json({}) : none();
  }
  if (body.shown !== undefined) {
    if (typeof body.shown !== 'boolean') return no('Send whether friends see it', 400);
    return (await showTrip(userId, id, body.shown)) ? NextResponse.json({}) : none();
  }
  const name = body.name === undefined ? undefined : parseName(body.name);
  const notes = body.notes === undefined ? undefined : parseNotes(body.notes);
  if (name === null || (body.notes !== undefined && notes === undefined) || (name === undefined && notes === undefined)) return no('Send a plan, a name or notes', 400);
  return (await describeTrip(userId, id, { name, notes })) ? NextResponse.json({ name, notes }) : none();
}

export async function DELETE(_: Request, params: Params) {
  const { userId, id } = await whose(params);
  if (!userId) return no('Unauthorized', 401);
  return (await deleteTrip(userId, id)) ? NextResponse.json({}) : none();
}
