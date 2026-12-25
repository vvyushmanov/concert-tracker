/**
 * A stand-in for Google's sign-in (#196), Google Calendar (#237) and Google Drive (#326): what lib/google/,
 * lib/googleCalendar/api.ts and lib/driveBackup/api.ts call, and no more. The database tests start it themselves; the UI
 * tests run it as a server next to the app (playwright.config.ts):
 *
 *   npx tsx tests/fake-google.ts 3122
 *
 * GET  /o/oauth2/v2/auth   the page where a person picks their account. They say which one
 * GET  /agree              and are sent back with a code for it
 * POST /token              the code for an ID token, as strict as Google is about it; a new access token
 * POST /revoke             the permission is given back
 * *    /calendar/v3/…      the calendars the app has made, and what is in them
 * *    /drive/v3/…         the files the app has made, /upload/… how they get there
 *
 * For the UI tests, about one account each: GET /test?account=ann says what is in its calendars,
 * POST /test?account=ann&trouble=off|down|full|ended|deleted makes trouble (none: it is over).
 * GET /test/drive?account=ann says what is on its Drive.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';

export const FAKE_GOOGLE = { clientId: 'fake-google-client', clientSecret: 'fake-google-secret' };

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'application/vnd.google-apps.folder';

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
export interface FakeFile {
  id: string;
  account: string;
  name: string;
  mimeType: string;
  parent: string | null;
  createdTime: string;
  appProperties: Record<string, string>;
  content: Buffer;
  /** In the bin. What is in a folder there is there, too. */
  trashed?: boolean;
}
/** off: the API isn't switched on in the app's project. down: an error on Google's side. early: it doesn't know the new calendar everywhere yet, so nothing can be put there. full: no room on their Drive. broken: a file loses its end on the way. lost: it arrives, and the answer doesn't. */
type Trouble = 'off' | 'down' | 'early' | 'full' | 'broken' | 'lost';
type Answer = [status: number, body?: unknown, headers?: Record<string, string>];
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
  private grants = new Map<string, { account: string; scope: string }>();
  calendars = new Map<string, FakeCalendar>();
  /** By account. */
  trouble = new Map<string, Trouble>();
  files = new Map<string, FakeFile>();
  private uploads = new Map<string, Omit<FakeFile, 'content'> & { bytes: number }>();
  /** What Google's clock says, in Unix seconds. */
  clock = () => Date.now() / 1000;
  /** So many files on a page of a list. */
  pageSize = 1000;
  /** Requests to the calendar and the Drive, as `POST /calendars/cal-1/events`. */
  asked: string[] = [];

  constructor() {
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url!, this.at);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const sent = Buffer.concat(chunks);
      const raw = sent.toString();
      const q = url.searchParams;
      if (url.pathname === '/o/oauth2/v2/auth') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end(this.page(q));
      if (url.pathname === '/agree') {
        const code = this.code({ account: q.get('account')!, nonce: q.get('nonce')!, challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')!, ...(q.get('offline') && { scope: ['openid', q.has('calendar') && CALENDAR_SCOPE, q.has('drive') && DRIVE_SCOPE].filter(Boolean).join(' ') }) });
        return void res.writeHead(302, { Location: `${q.get('redirect_uri')}?${new URLSearchParams({ state: q.get('state')!, code })}` }).end();
      }
      const [status, body, headers]: Answer = url.pathname === '/token' ? this.token(new URLSearchParams(raw))
        : url.pathname === '/revoke' ? this.revoke(new URLSearchParams(raw).get('token')!)
        : url.pathname.startsWith('/calendar/v3/') ? this.calendar(req.method!, url.pathname.slice('/calendar/v3'.length), req.headers.authorization, raw)
        : /^\/(upload\/)?drive\/v3\/files/.test(url.pathname) ? this.drive(req.method!, url, req.headers, sent)
        : url.pathname === '/test/drive' ? [200, this.onDrive(q.get('account')!).map(({ content, ...file }) => ({ ...file, bytes: content.length }))]
        : url.pathname === '/test' ? this.test(req.method!, q.get('account')!, q.get('trouble'))
        : [200, 'ready'];
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(Buffer.isBuffer(body) ? body : body === undefined ? '' : JSON.stringify(body));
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
        ${q.get('scope')?.includes(CALENDAR_SCOPE) ? '<label><input type="checkbox" name="calendar" checked> Make calendars and change them</label>' : ''}
        ${q.get('scope')?.includes(DRIVE_SCOPE) ? '<label><input type="checkbox" name="drive" checked> Put files on your Drive and see those</label>' : ''}<button>Continue</button></form>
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
    return [200, { access_token: 'access', token_type: 'Bearer', expires_in: 3599, scope: scope ?? 'openid email', id_token: idToken, ...(scope && { refresh_token: this.grant(account, scope) }) }];
  }

  /** As if this account had said yes, without `scope` to the calendar. Its refresh token. */
  grant(account: string, scope = CALENDAR_SCOPE): string {
    const refresh = `refresh-${++this.made}`;
    this.grants.set(refresh, { account, scope });
    return refresh;
  }
  holds = (refresh: string) => this.grants.has(refresh);
  /** One token given back is all of them: whatever the account has allowed this app. */
  private revoke(refresh: string): Answer {
    const grant = this.grants.get(refresh);
    if (!grant) return [400, { error: 'invalid_token' }];
    this.end(grant.account);
    return [200, {}];
  }
  /** They take the permission back in their Google account. */
  end(account: string) {
    for (const [refresh, grant] of this.grants) if (grant.account === account) this.grants.delete(refresh);
  }
  /** Who asks, or why they may not. */
  private who(login: string | undefined, scope: string, api: string): string | Answer {
    const grant = this.grants.get(login?.replace('Bearer access-', '') ?? '');
    if (!grant) return no(401, 'authError', 'Invalid Credentials');
    if (!grant.scope.includes(scope)) return no(403, 'insufficientPermissions', 'Request had insufficient authentication scopes.');
    const trouble = this.trouble.get(grant.account);
    if (trouble === 'off') return no(403, 'accessNotConfigured', `${api} has not been used in project 1 before or it is disabled.`);
    return trouble === 'down' ? no(503, 'backendError', 'Service unavailable') : grant.account;
  }
  of = (account: string) => [...this.calendars.values()].filter((c) => c.account === account);

  private test(method: string, account: string, trouble: string | null): Answer {
    if (method === 'POST') {
      this.trouble.delete(account);
      if (trouble === 'off' || trouble === 'down' || trouble === 'full') this.trouble.set(account, trouble);
      if (trouble === 'ended') this.end(account);
      if (trouble === 'deleted') for (const { id } of this.of(account)) this.calendars.delete(id);
    }
    return [200, this.of(account).map(({ summary, events }) => ({ summary, events: [...events.values()] }))];
  }

  private calendar(method: string, path: string, login: string | undefined, raw: string): Answer {
    this.asked.push(`${method} ${path}`);
    const account = this.who(login, CALENDAR_SCOPE, 'Google Calendar API');
    if (typeof account !== 'string') return account;
    const trouble = this.trouble.get(account);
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

  private inBin = (file: FakeFile): boolean => !!file.trashed || (file.parent !== null && !!this.files.get(file.parent)?.trashed);
  /** What the app sees there, without the bin. */
  onDrive = (account: string) => [...this.files.values()].filter((f) => f.account === account && !this.inBin(f));

  private drive(method: string, url: URL, headers: Record<string, string | string[] | undefined>, sent: Buffer): Answer {
    const q = url.searchParams;
    const [, id] = url.pathname.split('/files');
    this.asked.push(`${method} ${url.pathname.replace(/\/drive\/v3/, '')}`);
    // The address of an upload is enough: whoever has it may write
    const upload = this.uploads.get(q.get('upload_id') ?? '');
    if (upload && method === 'PUT') {
      const trouble = this.trouble.get(upload.account);
      const { bytes, ...file } = upload;
      if (sent.length !== bytes) return no(400, 'badRequest', 'Bad Request');
      this.uploads.delete(q.get('upload_id')!);
      const made = { ...file, content: trouble === 'broken' ? sent.subarray(0, -10) : sent };
      this.files.set(made.id, made);
      return trouble === 'lost' ? no(503, 'backendError', 'Service unavailable') : [200, this.shown(made)];
    }
    const account = this.who(headers.authorization as string, DRIVE_SCOPE, 'Google Drive API');
    if (typeof account !== 'string') return account;
    if (id) {
      const file = this.files.get(decodeURIComponent(id.slice(1)));
      if (!file || file.account !== account) return no(404, 'notFound', 'File not found.');
      if (method === 'DELETE') this.files.delete(file.id);
      return method === 'DELETE' ? [204] : [200, q.get('alt') === 'media' ? file.content : this.shown(file)];
    }
    if (method === 'GET') {
      if (q.get('q') !== "trashed = false and 'me' in owners") return no(400, 'invalid', 'Only this one question is known here');
      const all = this.onDrive(account);
      const from = Number(q.get('pageToken') ?? 0);
      const to = from + Math.min(this.pageSize, Number(q.get('pageSize') ?? 100));
      return [200, { files: all.slice(from, to).map(this.shown), ...(to < all.length && { nextPageToken: String(to) }) }];
    }
    const { name, mimeType, parents, appProperties = {}, createdTime = new Date(this.clock() * 1000).toISOString() } = JSON.parse(sent.toString());
    if (Object.entries<string>(appProperties).some(([key, value]) => Buffer.byteLength(key + value) > 124)) return no(400, 'invalid', 'A property is too long.');
    const parent: string | null = parents?.[0] ?? null;
    if (parent !== null && this.files.get(parent)?.account !== account) return no(404, 'notFound', `File not found: ${parent}.`);
    const made = { id: `file-${++this.made}`, account, name, mimeType, parent, createdTime, appProperties };
    if (!url.pathname.startsWith('/upload/')) {
      this.files.set(made.id, { ...made, content: Buffer.alloc(0) });
      return [200, { id: made.id }];
    }
    if (this.trouble.get(account) === 'full') return no(403, 'storageQuotaExceeded', "The user's Drive storage quota has been exceeded.");
    this.uploads.set(`upload-${made.id}`, { ...made, bytes: Number(headers['x-upload-content-length']) });
    return [200, undefined, { Location: `${this.at}/upload/drive/v3/files?uploadType=resumable&upload_id=upload-${made.id}` }];
  }
  private shown = ({ id, name, mimeType, createdTime, appProperties, content }: FakeFile) => ({
    id, name, mimeType, createdTime, appProperties, ...(mimeType !== FOLDER && { size: String(content.length), md5Checksum: createHash('md5').update(content).digest('hex') }),
  });
}

if (process.argv[1]?.endsWith('fake-google.ts')) {
  void new FakeGoogle().listen(Number(process.argv[2])).then((at) => console.log(`fake Google at ${at}`));
}
