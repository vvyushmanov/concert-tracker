/**
 * A stand-in for Google's sign-in (#196) and Google Calendar (#237): what lib/google/api.ts and
 * lib/googleCalendar/api.ts call, and no more. The database tests start it themselves; the UI
 * tests run it as a server next to the app (playwright.config.ts):
 *
 *   npx tsx tests/fake-google.ts 3122
 *
 * GET  /o/oauth2/v2/auth   the page where a person picks their account. They say which one
 * GET  /agree              and are sent back with a code for it
 * POST /token              the code for an ID token, as strict as Google is about it; a new access token
 * POST /revoke             the permission is given back
 * *    /calendar/v3/…      the calendars the app has made, and what is in them
 *
 * For the UI tests, about one account each: GET /test?account=ann says what is in its calendars,
 * POST /test?account=ann&trouble=off|down|ended|deleted makes trouble (none: it is over).
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';

export const FAKE_GOOGLE = { clientId: 'fake-google-client', clientSecret: 'fake-google-secret' };

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';

interface Code {
  account: string;
  /** What they allowed, for good. Without: only who they are, this once. */
  scope?: string;
  nonce: string;
  challenge: string;
  redirectUri: string;
}
export interface FakeEvent {
  id: string;
  summary?: string;
  location?: string;
  description?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  [other: string]: unknown;
}
interface FakeCalendar {
  id: string;
  account: string;
  summary: string;
  events: Map<string, FakeEvent>;
  /** The IDs of deleted events stay taken. */
  deleted: Set<string>;
}
/** off: the API isn't switched on in the app's project. down: an error on Google's side. early: it doesn't know the new calendar everywhere yet, so nothing can be put there. */
type Trouble = 'off' | 'down' | 'early';
type Answer = [status: number, body?: unknown];
const no = (status: number, reason: string, message = reason): Answer => [status, { error: { code: status, message, errors: [{ reason, message }] } }];

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const part = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');

export class FakeGoogle {
  private server: Server;
  private codes = new Map<string, Code>();
  private at = '';
  private made = 0;
  /** What the next ID token says differently. */
  claims: object = {};
  /** Whose refresh token it is. */
  private grants = new Map<string, string>();
  calendars = new Map<string, FakeCalendar>();
  /** By account. */
  trouble = new Map<string, Trouble>();
  /** Requests to the calendar, as `POST /calendars/cal-1/events`. */
  asked: string[] = [];

  constructor() {
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url!, this.at);
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const q = url.searchParams;
      if (url.pathname === '/o/oauth2/v2/auth') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end(this.page(q));
      if (url.pathname === '/agree') {
        const code = this.code({ account: q.get('account')!, nonce: q.get('nonce')!, challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')!, ...(q.get('offline') && { scope: q.has('calendar') ? `openid ${CALENDAR_SCOPE}` : 'openid' }) });
        return void res.writeHead(302, { Location: `${q.get('redirect_uri')}?${new URLSearchParams({ state: q.get('state')!, code })}` }).end();
      }
      const [status, body]: Answer = url.pathname === '/token' ? this.token(new URLSearchParams(raw))
        : url.pathname === '/revoke' ? this.revoke(new URLSearchParams(raw).get('token')!)
        : url.pathname.startsWith('/calendar/v3/') ? this.calendar(req.method!, url.pathname.slice('/calendar/v3'.length), req.headers.authorization, raw)
        : url.pathname === '/test' ? this.test(req.method!, q.get('account')!, q.get('trouble'))
        : [200, 'ready'];
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(body === undefined ? '' : JSON.stringify(body));
    });
  }

  listen(port = 0): Promise<string> {
    return new Promise((resolve) => this.server.listen(port, 'localhost', () => resolve((this.at = `http://localhost:${(this.server.address() as { port: number }).port}`))));
  }
  close = () => this.server.close();

  code(of: Code): string {
    const code = `code-${++this.made}`;
    this.codes.set(code, of);
    return code;
  }

  private page(q: URLSearchParams): string {
    if (q.get('client_id') !== FAKE_GOOGLE.clientId) return 'Error 401: invalid_client';
    const hidden = (names: string[]) => names.map((name) => `<input type="hidden" name="${name}" value="${escape(q.get(name) ?? '')}">`).join('');
    return `<!doctype html><html lang="en"><title>Google</title><h1>Choose an account</h1><p>It gets: ${escape(q.get('scope') ?? '')}</p>
      <form action="/agree">${hidden(['redirect_uri', 'state', 'nonce', 'code_challenge'])}<label>Account <input name="account" value="${escape(q.get('login_hint')?.replace(/^sub-/, '') ?? '')}"></label>
        ${q.get('access_type') === 'offline' && q.get('prompt')?.includes('consent') ? '<input type="hidden" name="offline" value="1">' : ''}
        ${q.get('scope')?.includes(CALENDAR_SCOPE) ? '<label><input type="checkbox" name="calendar" checked> Make calendars and change them</label>' : ''}<button>Continue</button></form>
      <form action="${escape(q.get('redirect_uri') ?? '')}">${hidden(['state'])}<input type="hidden" name="error" value="access_denied"><button>Cancel</button></form></html>`;
  }

  private token(form: URLSearchParams): Answer {
    if (form.get('client_id') !== FAKE_GOOGLE.clientId || form.get('client_secret') !== FAKE_GOOGLE.clientSecret) return [401, { error: 'invalid_client' }];
    if (form.get('grant_type') === 'refresh_token') {
      const refresh = form.get('refresh_token') ?? '';
      return this.grants.has(refresh) ? [200, { access_token: `access-${refresh}`, token_type: 'Bearer', expires_in: 3599 }] : [400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }];
    }
    const code = this.codes.get(form.get('code') ?? '');
    this.codes.delete(form.get('code') ?? ''); // it works once
    const verified = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === code?.challenge;
    if (!code || !verified || form.get('redirect_uri') !== code.redirectUri) return [400, { error: 'invalid_grant' }];
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: this.at, aud: FAKE_GOOGLE.clientId, azp: FAKE_GOOGLE.clientId, sub: `sub-${code.account}`, email: `${code.account}@example.com`, email_verified: true,
      nonce: code.nonce, iat: now, exp: now + 3600, ...this.claims,
    };
    this.claims = {};
    const idToken = `${part({ alg: 'RS256', kid: 'fake', typ: 'JWT' })}.${part(claims)}.${Buffer.from('signature').toString('base64url')}`;
    const { scope, account } = code;
    return [200, { access_token: 'access', token_type: 'Bearer', expires_in: 3599, scope: scope ?? 'openid email', id_token: idToken, ...(scope && { refresh_token: this.grant(account) }) }];
  }

  /** As if this account had said yes to the calendar. Its refresh token. */
  grant(account: string): string {
    const refresh = `refresh-${++this.made}`;
    this.grants.set(refresh, account);
    return refresh;
  }
  holds = (refresh: string) => this.grants.has(refresh);
  private revoke = (refresh: string): Answer => (this.grants.delete(refresh) ? [200, {}] : [400, { error: 'invalid_token' }]);
  /** They take the permission back in their Google account. */
  end(account: string) {
    for (const [refresh, whose] of this.grants) if (whose === account) this.grants.delete(refresh);
  }
  of = (account: string) => [...this.calendars.values()].filter((c) => c.account === account);

  private test(method: string, account: string, trouble: string | null): Answer {
    if (method === 'POST') {
      this.trouble.delete(account);
      if (trouble === 'off' || trouble === 'down') this.trouble.set(account, trouble);
      if (trouble === 'ended') this.end(account);
      if (trouble === 'deleted') for (const { id } of this.of(account)) this.calendars.delete(id);
    }
    return [200, this.of(account).map(({ summary, events }) => ({ summary, events: [...events.values()] }))];
  }

  private calendar(method: string, path: string, login: string | undefined, raw: string): Answer {
    this.asked.push(`${method} ${path}`);
    const account = this.grants.get(login?.replace('Bearer access-', '') ?? '');
    if (!account) return no(401, 'authError', 'Invalid Credentials');
    const trouble = this.trouble.get(account);
    if (trouble === 'off') return no(403, 'accessNotConfigured', 'Google Calendar API has not been used in project 1 before or it is disabled.');
    if (trouble === 'down') return no(503, 'backendError', 'Service unavailable');
    const body = raw ? JSON.parse(raw) : {};
    const [, , calendarId, , eventId] = path.split('/').map(decodeURIComponent);
    if (!calendarId) {
      const made = { id: `cal-${++this.made}@group.calendar.google.com`, account, summary: body.summary, events: new Map(), deleted: new Set<string>() };
      this.calendars.set(made.id, made);
      return [200, { kind: 'calendar#calendar', id: made.id, summary: made.summary }];
    }
    const calendar = this.calendars.get(calendarId);
    if (!calendar || calendar.account !== account) return no(404, 'notFound', 'Not Found');
    if (path.split('/').length === 3) {
      if (method === 'DELETE') this.calendars.delete(calendarId);
      return method === 'DELETE' ? [204] : [200, { id: calendarId, summary: calendar.summary }];
    }
    /** One day or one time each, and the end after the start. */
    const right = ({ start, end }: FakeEvent) => [start, end].every((at) => at && !at.date !== !at.dateTime) && (start.date ?? start.dateTime)! < (end.date ?? end.dateTime)!;
    if (method === 'POST') {
      if (trouble === 'early') return no(404, 'notFound', 'Not Found');
      if (!/^[a-v0-9]{5,1024}$/.test(body.id) || !right(body)) return no(400, 'invalid', 'Bad Request');
      if (calendar.events.has(body.id) || calendar.deleted.has(body.id)) return no(409, 'duplicate', 'The requested identifier already exists.');
      calendar.events.set(body.id, body);
      return [200, body];
    }
    const event = calendar.events.get(eventId);
    if (!event) return calendar.deleted.has(eventId) ? no(410, 'deleted', 'Resource has been deleted') : no(404, 'notFound', 'Not Found');
    if (method === 'DELETE') {
      calendar.events.delete(eventId);
      calendar.deleted.add(eventId);
      return [204];
    }
    // PATCH: what isn't named stays, also inside of `start`; null takes it away.
    const merge = (old: any, change: any): any => (change && typeof change === 'object'
      ? Object.fromEntries(Object.entries({ ...old, ...Object.fromEntries(Object.entries(change).map(([k, v]) => [k, merge(old?.[k], v)])) }).filter(([, v]) => v !== null))
      : change);
    const next = merge(event, body);
    if (!right(next)) return no(400, 'invalid', 'Bad Request');
    calendar.events.set(eventId, next);
    return [200, next];
  }
}

if (process.argv[1]?.endsWith('fake-google.ts')) {
  void new FakeGoogle().listen(Number(process.argv[2])).then((at) => console.log(`fake Google at ${at}`));
}
