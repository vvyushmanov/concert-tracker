import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { resolveConcertId } from '@/lib/concertAlias';
import { loadConcert, parseConcertId } from '@/lib/concertDetail';
import { CONCERT_STATUSES, isConcertStatus, isSaved } from '@/lib/concertStatus';
import { saveMark } from '@/lib/marks';
import { kickFlights } from '@/lib/flights/job';
import { kickCalendar } from '@/lib/googleCalendar/sync';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    const requestedId = parseConcertId((await params).id);
    if (requestedId === null) {
      return NextResponse.json({ error: 'Invalid concert ID' }, { status: 400 });
    }
    const concertId = await resolveConcertId(requestedId);

    const concert = await loadConcert(concertId, session ? parseInt(session.user.id) : null);
    if (!concert) {
      return NextResponse.json({ error: 'Concert not found' }, { status: 404 });
    }
    return NextResponse.json(concert);
  } catch (error) {
    console.error('Error fetching concert:', error);
    return NextResponse.json({ error: 'Failed to fetch concert' }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const requestedId = parseConcertId((await params).id);
    const userId = parseInt(session.user.id);
    if (requestedId === null) {
      return NextResponse.json({ error: 'Invalid concert ID' }, { status: 400 });
    }

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
    }
    const { status, isPrivate } = body ?? {};
    let { notes } = body ?? {};

    // Say so instead of answering 200: a tab from an old release would show as saved what wasn't.
    if (status === undefined && notes === undefined && isPrivate === undefined) {
      return NextResponse.json({ error: 'Nothing to change: send status, notes or isPrivate' }, { status: 400 });
    }
    if (status !== undefined && !isConcertStatus(status)) {
      return NextResponse.json({ error: `status must be one of ${CONCERT_STATUSES.join(', ')}` }, { status: 400 });
    }
    if (notes !== undefined && notes !== null && typeof notes !== 'string') {
      return NextResponse.json({ error: 'notes must be a string or null' }, { status: 400 });
    }
    if (isPrivate !== undefined && typeof isPrivate !== 'boolean') {
      return NextResponse.json({ error: 'isPrivate must be a boolean' }, { status: 400 });
    }
    // An empty or blank note is no note: store NULL.
    if (typeof notes === 'string' && notes.trim() === '') notes = null;

    const concertId = await saveMark(userId, requestedId, { status, notes, isPrivate });
    if (concertId === null) {
      return NextResponse.json({ error: 'Concert not found' }, { status: 404 });
    }

    // A saved concert gets a live flight price.
    if (status !== undefined && isSaved(status)) kickFlights();
    if (status !== undefined) kickCalendar(userId); // into their Google Calendar, or out of it

    const concert = await loadConcert(concertId, userId);
    if (!concert) {
      return NextResponse.json({ error: 'Concert not found' }, { status: 404 });
    }
    return NextResponse.json(concert);
  } catch (error) {
    console.error('Error updating concert:', error);
    return NextResponse.json({ error: 'Failed to update concert' }, { status: 500 });
  }
}
