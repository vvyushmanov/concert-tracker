/** What an entry of the calendar "Concerts" says (#237), and what of it has to be sent. Pure functions. */
import { calendarEvent, type CalendarConcert, type CalendarEvent } from '@/lib/calendarEvent';

export type Entry = Omit<CalendarEvent, 'id'>;

export function entryOf(concert: CalendarConcert, origin: string): Entry {
  const { id: _, ...entry } = calendarEvent(concert, origin);
  return entry;
}

const isoDay = (day: string) => `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;

/**
 * As Google wants it: all of a new entry, or of a known one only what is different from what was sent
 * `before`. So the user can give it a time, a color, a reminder, and that stays until the concert
 * itself moves. Null: nothing is different.
 */
export function eventFor(entry: Entry, before: Entry | null): object | null {
  const differs = (...keys: (keyof Entry)[]) => !before || keys.some((key) => entry[key] !== before[key]);
  // The nulls: a start time the user has set doesn't go with the new day by itself.
  const day = (date: string) => ({ date: isoDay(date), ...(before && { dateTime: null, timeZone: null }) });
  const event = {
    ...(differs('title') && { summary: entry.title }),
    ...(differs('firstDay', 'endsBefore') && { start: day(entry.firstDay), end: day(entry.endsBefore) }),
    ...(differs('location') && { location: entry.location }),
    ...(differs('details') && { description: entry.details }),
    ...(differs('url') && { source: { title: 'Concert Tracker', url: entry.url } }),
    ...(!before && { transparency: 'transparent' }), // the day isn't busy: it is an evening
  };
  return Object.keys(event).length > 0 ? event : null;
}
