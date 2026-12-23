/** A concert as an entry of somebody's calendar (#232): for Google's page with everything filled in, and as a file for the others. Pure functions. */
import { concertDayKey, DAY_SECONDS, lastDay, utcDayStart } from './concertDates';
import { placeText, type ConcertPlaceFacts } from './concertLinks';
import { artistsLabel, eventLine, isFestival, ROW_MAX_ARTISTS, rowArtists, type RowConcert } from './concertRow';

/** A festival can have a hundred: the link to Google has to stay short enough for a browser. */
const MAX_LINEUP = 40;

export interface CalendarConcert extends ConcertPlaceFacts, Pick<RowConcert, 'eventName' | 'dateStart' | 'dateEnd' | 'artists'> {
  id: number;
  eventUrl: string;
  performers: string[];
  /** The source lists it no more (#92). */
  delistedAt?: number | null;
}

export interface CalendarEvent {
  id: number;
  title: string;
  /** `20270301`. All day: the source gives no start time. */
  firstDay: string;
  /** The day after the last one, as both formats want it. */
  endsBefore: string;
  location: string;
  details: string;
  url: string;
}

/** `origin`: where this app is, for the link back to the concert. */
export function calendarEvent(concert: CalendarConcert, origin: string): CalendarEvent {
  const { id, performers, eventName, eventUrl, dateStart, cityMapping } = concert;
  const gone = concert.delistedAt != null;
  const row: RowConcert = { ...concert, performers: JSON.stringify(performers) };
  const names = rowArtists(row); // the headliner's, when the user follows nobody on the bill
  const yours = (concert.artists ?? []).some((a) => a.artist.followed) ? names : [];
  const festival = isFestival(row);
  const lineup = performers.length > 0 ? performers : (concert.artists ?? []).map((a) => a.artist.name);
  const url = `${origin}/concerts/${id}`;
  const day = (seconds: number) => concertDayKey(seconds).replaceAll('-', '');
  return {
    id,
    title: `${gone ? 'No longer listed: ' : ''}${festival ? eventName : artistsLabel(names) || eventName}, ${cityMapping.originalCity}`,
    firstDay: day(dateStart),
    endsBefore: day(utcDayStart(lastDay(concert)) + DAY_SECONDS),
    location: placeText(concert),
    details: [
      gone && 'It may be cancelled or moved: check with the venue or ticket shop before you book or travel.',
      festival ? yours.length > 0 && `Your artists: ${yours.join(', ')}` : eventLine(row, names.slice(0, ROW_MAX_ARTISTS)),
      lineup.length > 0 && `Line-up: ${lineup.slice(0, MAX_LINEUP).join(', ')}${lineup.length > MAX_LINEUP ? ` +${lineup.length - MAX_LINEUP}` : ''}`,
      `Tickets and start time: ${eventUrl}`,
      `In Concert Tracker: ${url}`,
    ]
      .filter(Boolean)
      .join('\n'),
    url,
  };
}

/** Google Calendar's page for a new entry; on a phone, its app. */
export function googleCalendarUrl({ title, firstDay, endsBefore, location, details }: CalendarEvent): string {
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${firstDay}/${endsBefore}`, location, details })}`;
}

const escapeText = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n').replace(/[\u0000-\u001f\u007f]/g, ' ');

/** At most 75 bytes a line, never cut inside a letter (RFC 5545, 3.1). */
function fold(line: string): string {
  let folded = '';
  let bytes = 0;
  for (const char of line) {
    const size = new TextEncoder().encode(char).length;
    if (bytes + size > 75) {
      folded += '\r\n ';
      bytes = 1;
    }
    folded += char;
    bytes += size;
  }
  return folded;
}

/** An iCalendar file. The same concert keeps its UID, so a second import changes the entry and adds none. */
export function calendarFile(event: CalendarEvent, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, '');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Concert Tracker//EN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:concert-${event.id}@concert-tracker`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${event.firstDay}`,
    `DTEND;VALUE=DATE:${event.endsBefore}`,
    `SUMMARY:${escapeText(event.title)}`,
    `LOCATION:${escapeText(event.location)}`,
    `DESCRIPTION:${escapeText(event.details)}`,
    `URL:${event.url}`,
    'TRANSP:TRANSPARENT', // the day isn't busy: it is an evening
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .map((line) => `${fold(line)}\r\n`)
    .join('');
}
