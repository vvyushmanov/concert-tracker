/** GET: the concert as a calendar file (#232), for Apple's, Outlook's and any other calendar. */
import { auth } from '@/auth';
import { calendarEvent, calendarFile } from '@/lib/calendarEvent';
import { resolveConcertId } from '@/lib/concertAlias';
import { loadConcert, parseConcertId } from '@/lib/concertDetail';
import { publicOrigin } from '@/lib/publicUrl';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const asked = parseConcertId((await params).id);
  if (asked === null) return Response.json({ error: 'Invalid concert ID' }, { status: 400 });
  const concert = await loadConcert(await resolveConcertId(asked), parseInt(session.user.id));
  if (!concert) return Response.json({ error: 'Concert not found' }, { status: 404 });
  return new Response(calendarFile(calendarEvent(concert, publicOrigin(request.headers)), new Date()), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      // Inline: an iPhone then offers to add it. Browsers that can't show it save it under this name.
      'Content-Disposition': `inline; filename="concert-${concert.id}.ics"`,
      'Cache-Control': 'no-store',
    },
  });
}
