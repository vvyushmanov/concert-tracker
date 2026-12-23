/**
 * A stand-in for Google's sign-in (#196): what lib/google/api.ts calls, and no more. The database
 * test starts it itself; the UI tests run it as a server next to the app (playwright.config.ts):
 *
 *   npx tsx tests/fake-google.ts 3122
 *
 * GET  /o/oauth2/v2/auth   the page where a person picks their account. They say which one
 * GET  /agree              and are sent back with a code for it
 * POST /token              the code for an ID token, as strict as Google is about it
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';

export const FAKE_GOOGLE = { clientId: 'fake-google-client', clientSecret: 'fake-google-secret' };

interface Code {
  account: string;
  nonce: string;
  challenge: string;
  redirectUri: string;
}
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const part = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');

export class FakeGoogle {
  private server: Server;
  private codes = new Map<string, Code>();
  private at = '';
  private made = 0;
  /** What the next ID token says differently. */
  claims: object = {};

  constructor() {
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url!, this.at);
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const q = url.searchParams;
      if (url.pathname === '/o/oauth2/v2/auth') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end(this.page(q));
      if (url.pathname === '/agree') {
        const code = this.code({ account: q.get('account')!, nonce: q.get('nonce')!, challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')! });
        return void res.writeHead(302, { Location: `${q.get('redirect_uri')}?${new URLSearchParams({ state: q.get('state')!, code })}` }).end();
      }
      const [status, body] = url.pathname === '/token' ? this.token(new URLSearchParams(raw)) : [200, 'ready'];
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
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
      <form action="/agree">${hidden(['redirect_uri', 'state', 'nonce', 'code_challenge'])}<label>Account <input name="account"></label><button>Continue</button></form>
      <form action="${escape(q.get('redirect_uri') ?? '')}">${hidden(['state'])}<input type="hidden" name="error" value="access_denied"><button>Cancel</button></form></html>`;
  }

  private token(form: URLSearchParams): [number, unknown] {
    const code = this.codes.get(form.get('code') ?? '');
    if (form.get('client_id') !== FAKE_GOOGLE.clientId || form.get('client_secret') !== FAKE_GOOGLE.clientSecret) return [401, { error: 'invalid_client' }];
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
    return [200, { access_token: 'access', token_type: 'Bearer', expires_in: 3599, scope: 'openid email', id_token: idToken }];
  }
}

if (process.argv[1]?.endsWith('fake-google.ts')) {
  void new FakeGoogle().listen(Number(process.argv[2])).then((at) => console.log(`fake Google at ${at}`));
}
