/**
 * Google, to know who somebody is (#196), docs/SIGN_IN.md. Nothing of theirs is read, and no
 * token is kept, unless they want the calendar "Concerts" (#237, lib/googleCalendar/) or a copy of
 * their backup on Google Drive (#326, lib/driveBackup/).
 * oauth4webapi checks what comes back, also that the ID token is for this app and for this
 * attempt; the token's signature is not checked, because it comes from Google itself over TLS
 * (OpenID Connect Core, 3.1.3.7). Server only.
 */
import * as oauth from 'oauth4webapi';
import { prisma } from '@/lib/prisma';

export const APP_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];
/** `email` only to show which account it is. */
const SCOPES = 'openid email';
/** To make calendars of its own and change what is in them. It sees none of the user's others. */
export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
/** To put files there and see those it has put there, no others. */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TIMEOUT_MS = 15_000;

export interface GoogleApp {
  clientId: string;
  clientSecret: string;
}
export interface Secrets {
  state: string;
  nonce: string;
  verifier: string;
}
/** What lasts longer than the visit: only if it was asked for. `scopes`: what they allowed of it. */
export interface Grant {
  refresh: string;
  scopes: string;
}
export type GoogleAnswer = { kind: 'ok'; subject: string; name: string; grant?: Grant } | { kind: 'refused' | 'failed'; detail: string };

/** This server's app at Google, from the global settings. Null: nobody has made one. */
export async function googleApp(): Promise<GoogleApp | null> {
  const rows = await prisma.setting.findMany({ where: { key: { in: APP_KEYS } } });
  const [clientId, clientSecret] = APP_KEYS.map((key) => rows.find((r) => r.key === key)?.value.trim());
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Another address for the tests' server only. */
export function google() {
  const test = process.env.GOOGLE_ACCOUNTS_URL;
  const issuer = test || 'https://accounts.google.com';
  const tokens = test || 'https://oauth2.googleapis.com';
  return { issuer, authorization_endpoint: `${issuer}/o/oauth2/v2/auth`, token_endpoint: `${tokens}/token`, revocation_endpoint: `${tokens}/revoke` } satisfies oauth.AuthorizationServer;
}

export const newSecrets = (): Secrets => ({ state: oauth.generateRandomState(), nonce: oauth.generateRandomNonce(), verifier: oauth.generateRandomCodeVerifier() });

/**
 * Where they pick an account. They always do: the one signed in at Google may be another than they mean.
 * `more`: also this permission, for good. `subject`: the account it is to be, if it is known already.
 */
export async function authorizeUrl(app: GoogleApp, secrets: Secrets, redirectUri: string, more?: { scope: string; subject?: string }): Promise<string> {
  return `${google().authorization_endpoint}?${new URLSearchParams({
    client_id: app.clientId, response_type: 'code', redirect_uri: redirectUri, scope: SCOPES, state: secrets.state, nonce: secrets.nonce,
    code_challenge: await oauth.calculatePKCECodeChallenge(secrets.verifier), code_challenge_method: 'S256', prompt: 'select_account',
    // `consent`: Google gives a refresh token only to somebody who has just said yes.
    ...(more && { scope: `${SCOPES} ${more.scope}`, access_type: 'offline', prompt: more.subject ? 'consent' : 'select_account consent' }),
    ...(more?.subject && { login_hint: more.subject }),
  })}`;
}

/** Who came back. `query`: what Google sent them back with. */
export async function whoIsIt(app: GoogleApp, query: URLSearchParams, secrets: Secrets, redirectUri: string): Promise<GoogleAnswer> {
  const as = google();
  const client: oauth.Client = { client_id: app.clientId };
  try {
    const params = oauth.validateAuthResponse(as, client, query, secrets.state);
    const response = await oauth.authorizationCodeGrantRequest(as, client, oauth.ClientSecretPost(app.clientSecret), params, redirectUri, secrets.verifier, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      [oauth.allowInsecureRequests]: as.issuer.startsWith('http:'),
    });
    const tokens = await oauth.processAuthorizationCodeResponse(as, client, response, { expectedNonce: secrets.nonce, requireIdToken: true });
    const { sub, email } = oauth.getValidatedIdTokenClaims(tokens)!;
    const { refresh_token: refresh, scope } = tokens;
    return { kind: 'ok', subject: sub, name: typeof email === 'string' && email ? email : 'Google account', ...(refresh && { grant: { refresh, scopes: scope ?? '' } }) };
  } catch (e) {
    // Never the error itself: it may carry the reply, and a token in it.
    const { error, code, message } = e as { error?: string; code?: string; message?: string };
    const detail = [error ?? code, message].filter(Boolean).join(': ').slice(0, 200);
    return { kind: error === 'invalid_client' || error === 'unauthorized_client' ? 'refused' : 'failed', detail };
  }
}
