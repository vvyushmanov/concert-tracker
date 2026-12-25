/**
 * The calls of Google Calendar's API this app makes (#237), docs/GOOGLE_CALENDAR.md. Server only.
 * Never log a token or the client secret.
 */
import { type As, ask, type Body, DONE, json, text } from '@/lib/google/http';

const call = <T>({ access, signal }: As, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body: object | null, read: (body: Body) => T | null) =>
  // Another address for the tests' server only.
  ask(`${process.env.GOOGLE_ACCOUNTS_URL || 'https://www.googleapis.com'}/calendar/v3/calendars${path}`, {
    method,
    headers: { Authorization: `Bearer ${access}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  }, json(read), { signal, api: 'Google Calendar API' });
const at = (...ids: string[]) => ids.map((id) => `/${encodeURIComponent(id)}`).join('/events');

/** A new calendar of the user's. Its ID. */
export const createCalendar = (as: As, summary: string, description: string) => call(as, 'POST', '', { summary, description }, (body) => text(body?.id));
export const lookAtCalendar = (as: As, calendarId: string) => call(as, 'GET', at(calendarId), null, () => DONE);
export const deleteCalendar = (as: As, calendarId: string) => call(as, 'DELETE', at(calendarId), null, () => DONE);

export const insertEvent = (as: As, calendarId: string, id: string, event: object) => call(as, 'POST', `${at(calendarId)}/events`, { id, ...event }, () => DONE);
/** Only what is in `event` changes. */
export const patchEvent = (as: As, calendarId: string, id: string, event: object) => call(as, 'PATCH', at(calendarId, id), event, () => DONE);
export const deleteEvent = (as: As, calendarId: string, id: string) => call(as, 'DELETE', at(calendarId, id), null, () => DONE);
