/**
 * The calls of Google Calendar's API this app makes (#237), docs/GOOGLE_CALENDAR.md. Server only.
 * Never log a token or the client secret.
 */
import { google, type GoogleApp } from '@/lib/google/api';

export type Reply<T> =
  | { kind: 'ok'; value: T }
  /** No answer this time: too many requests, an error on their side, a timeout. */
  | { kind: 'retry'; detail: string }
  /** They say no, and will say it again: the app's secret, or the API isn't switched on for the app. */
  | { kind: 'refused'; detail: string }
  /** The permission is over: only the user can give a new one. */
  | { kind: 'ended'; detail: string }
  /** There is no such calendar or entry, or not any more. */
  | { kind: 'missing'; detail: string }
  /** An entry with this ID is there already, or was. */
  | { kind: 'exists'; detail: string }
  /** This one request isn't right. Others may be. */
  | { kind: 'bad'; detail: string };

/** For whom is asked. `signal`: the job is told to stop. */
export interface As {
  access: string;
  signal?: AbortSignal;
}

const TIMEOUT_MS = 15_000;
const HAPPENS = ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded'];
const NOT_SWITCHED_ON = 'the Google Calendar API is not switched on in the Google project of this server';

type Body = Record<string, any> | null;

async function ask<T>(url: string, init: RequestInit, read: (body: Body) => T | null, signal?: AbortSignal): Promise<Reply<T>> {
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const r = await fetch(url, { ...init, cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const body = (await r.json().catch(() => null)) as Body;
    if (r.ok) {
      const value = read(body);
      return value === null ? { kind: 'retry', detail: `HTTP ${r.status} without the expected data` } : { kind: 'ok', value };
    }
    // The login server's error is a word, the API's is an object with a sentence and reasons.
    const error = body?.error;
    const reason: unknown = typeof error === 'string' ? error : error?.errors?.[0]?.reason;
    if (reason === 'accessNotConfigured' || error?.details?.some?.((d: Body) => d?.reason === 'SERVICE_DISABLED')) return { kind: 'refused', detail: NOT_SWITCHED_ON };
    const said = typeof error === 'string' ? error : error?.message ?? reason;
    const detail = `HTTP ${r.status}${typeof said === 'string' ? ` (${said.slice(0, 160)})` : ''}`;
    if (reason === 'invalid_grant') return { kind: 'ended', detail };
    if (reason === 'invalid_client' || reason === 'unauthorized_client') return { kind: 'refused', detail };
    if (r.status === 403) return { kind: HAPPENS.includes(String(reason)) ? 'retry' : 'refused', detail };
    if (r.status === 404 || r.status === 410) return { kind: 'missing', detail };
    if (r.status === 409) return { kind: 'exists', detail };
    if (r.status === 400) return { kind: 'bad', detail };
    // 401 too: the token is new, so they have taken the permission back at this moment. The next login says so.
    return { kind: 'retry', detail };
  } catch (e) {
    signal?.throwIfAborted();
    return { kind: 'retry', detail: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'connection error' };
  }
}

const DONE = true as const;
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** A new access token. It lasts an hour, longer than any use of it here. */
export const newAccess = (app: GoogleApp, refresh: string, signal?: AbortSignal) =>
  ask<string>(google().token_endpoint, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: app.clientId, client_secret: app.clientSecret }),
  }, (body) => text(body?.access_token), signal);

/** Give the permission back. */
export const revoke = (refresh: string) => ask(google().revocation_endpoint, { method: 'POST', body: new URLSearchParams({ token: refresh }) }, () => DONE);

const call = <T>({ access, signal }: As, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body: object | null, read: (body: Body) => T | null) =>
  // Another address for the tests' server only.
  ask(`${process.env.GOOGLE_ACCOUNTS_URL || 'https://www.googleapis.com'}/calendar/v3/calendars${path}`, {
    method,
    headers: { Authorization: `Bearer ${access}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  }, read, signal);
const at = (...ids: string[]) => ids.map((id) => `/${encodeURIComponent(id)}`).join('/events');

/** A new calendar of the user's. Its ID. */
export const createCalendar = (as: As, summary: string, description: string) => call(as, 'POST', '', { summary, description }, (body) => text(body?.id));
export const lookAtCalendar = (as: As, calendarId: string) => call(as, 'GET', at(calendarId), null, () => DONE);
export const deleteCalendar = (as: As, calendarId: string) => call(as, 'DELETE', at(calendarId), null, () => DONE);

export const insertEvent = (as: As, calendarId: string, id: string, event: object) => call(as, 'POST', `${at(calendarId)}/events`, { id, ...event }, () => DONE);
/** Only what is in `event` changes. */
export const patchEvent = (as: As, calendarId: string, id: string, event: object) => call(as, 'PATCH', at(calendarId, id), event, () => DONE);
export const deleteEvent = (as: As, calendarId: string, id: string) => call(as, 'DELETE', at(calendarId, id), null, () => DONE);
