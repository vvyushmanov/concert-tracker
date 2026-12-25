/**
 * How Google's APIs are asked (#237, #326): the calendar "Concerts" and the backup on Google Drive.
 * Server only. Never log a token, the client secret or the address of an upload: who has that may write.
 */
import { google, type GoogleApp } from './api';

export type Reply<T> =
  | { kind: 'ok'; value: T }
  /** No answer this time: too many requests, an error on their side, a timeout. */
  | { kind: 'retry'; detail: string }
  /** They say no, and will say it again: the app's secret, or the API isn't switched on for the app. */
  | { kind: 'refused'; detail: string }
  /** The permission is over: only the user can give a new one. */
  | { kind: 'ended'; detail: string }
  /** The user has no room left there. */
  | { kind: 'full'; detail: string }
  /** There is no such thing, or not any more. */
  | { kind: 'missing'; detail: string }
  /** Something with this ID is there already, or was. */
  | { kind: 'exists'; detail: string }
  /** This one request isn't right. Others may be. */
  | { kind: 'bad'; detail: string };

/** For whom is asked. `signal`: the job is told to stop. */
export interface As {
  access: string;
  signal?: AbortSignal;
}
interface How {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Which API it is, for the one who has to switch it on. */
  api?: string;
}

const TIMEOUT_MS = 15_000;
const HAPPENS = ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded'];
export const FULL = 'your Google Drive is full';

export type Body = Record<string, any> | null;

/** `read`: what is wanted of a good answer; null: it isn't in it. */
export async function ask<T>(url: string, init: RequestInit, read: (r: Response) => T | null | Promise<T | null>, { signal, timeoutMs = TIMEOUT_MS, api = 'API' }: How = {}): Promise<Reply<T>> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const r = await fetch(url, { ...init, cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (r.ok) {
      const value = await read(r);
      return value === null ? { kind: 'retry', detail: `HTTP ${r.status} without the expected data` } : { kind: 'ok', value };
    }
    const body = (await r.json().catch(() => null)) as Body;
    // The login server's error is a word, the API's is an object with a sentence and reasons.
    const error = body?.error;
    const reason: unknown = typeof error === 'string' ? error : error?.errors?.[0]?.reason;
    if (reason === 'accessNotConfigured' || error?.details?.some?.((d: Body) => d?.reason === 'SERVICE_DISABLED')) return { kind: 'refused', detail: `the ${api} is not switched on in the Google project of this server` };
    if (reason === 'storageQuotaExceeded') return { kind: 'full', detail: FULL };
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

/** An answer in JSON. A deleted thing's has none. */
export const json = <T>(read: (body: Body) => T | null) => async (r: Response): Promise<T | null> => read((await r.json().catch(() => null)) as Body);
export const DONE = true as const;
export const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** A new access token. It lasts an hour, longer than any use of it here. */
export const newAccess = (app: GoogleApp, refresh: string, signal?: AbortSignal) =>
  ask<string>(google().token_endpoint, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: app.clientId, client_secret: app.clientSecret }),
  }, json((body) => text(body?.access_token)), { signal });

/** Give back all the user has allowed this app, not only what this token is for. */
export const revoke = (refresh: string) => ask(google().revocation_endpoint, { method: 'POST', body: new URLSearchParams({ token: refresh }) }, () => DONE);
