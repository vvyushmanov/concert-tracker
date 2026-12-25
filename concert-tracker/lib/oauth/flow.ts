/**
 * The way to Google or Spotify and back (#196), docs/SIGN_IN.md: to connect an account, to sign in
 * with it, or to join with an invitation. What the user is about is sealed in a cookie of this
 * browser for ten minutes, together with the secrets that the way back has to match. Server only.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { auth, signIn } from '@/auth';
import { connectDrive } from '@/lib/driveBackup/account';
import { authorizeUrl as googleUrl, CALENDAR_SCOPE, DRIVE_SCOPE, googleApp, type Grant, newSecrets, type Secrets, whoIsIt } from '@/lib/google/api';
import { connectCalendar } from '@/lib/googleCalendar/account';
import { type Account, linkAccount, type ProviderId, whose } from '@/lib/identities';
import { join, openInvite } from '@/lib/invites';
import { prisma } from '@/lib/prisma';
import { publicOrigin } from '@/lib/publicUrl';
import { getSetup } from '@/lib/setup';
import type { Step } from '@/lib/setupSteps';
import { safeCallbackUrl } from '@/lib/safeCallback';
import { open, seal } from '@/lib/secretBox';
import { CALLBACK as SPOTIFY_CALLBACK, connect, logIn, renew, SCOPES, spotifyApp, type SpotifyLogin } from '@/lib/spotify/account';
import { authorizeUrl as spotifyUrl } from '@/lib/spotify/api';
import { collectPlays } from '@/lib/spotify/collect';
import { recountPlays } from '@/lib/spotify/count';
import { readTop } from '@/lib/spotify/top';
import { usernameProblem } from '@/lib/users';
import { ticketFor } from './ticket';

type Purpose =
  /** `setup`: from the setup of the first sign-in (#198), and back to it. `calendar`: with the calendar "Concerts" (#237), `drive`: with a copy of the backup (#326), both at Google only. */
  | { kind: 'connect'; userId: number; setup?: boolean; calendar?: boolean; drive?: boolean }
  /** `ask`: Spotify shows whose account it is, also when it would wave them through. */
  | { kind: 'sign-in'; callbackUrl: string; ask: boolean }
  | { kind: 'join'; invite: string; username: string };
/** How it ended. The pages have a sentence for each (app/login/problems.ts, app/settings). */
export type Ending = 'connected' | 'denied' | 'refused' | 'failed' | 'taken' | 'other' | 'unticked' | 'unknown' | 'late' | 'name' | 'length';

type Login = { account: Account; spotify?: SpotifyLogin; grant?: Grant };
type Answer = { kind: 'ok'; login: Login } | { kind: 'refused' | 'failed'; detail: string };

const MINUTES = 10;
/** A cookie holds 4 KB. */
const LONGEST_CALLBACK = 1500;

interface Provider {
  callback: string;
  tab: string;
  /** The step of the setup that offers it. */
  step: Step;
  /** Null: this server has no app there. */
  authorize(secrets: Secrets, redirectUri: string, purpose: Purpose): Promise<string | null>;
  whoIsIt(query: URLSearchParams, secrets: Secrets, redirectUri: string): Promise<Answer>;
}

const noApp = { kind: 'failed' as const, detail: 'this server has no app there' };
const PROVIDERS: Record<ProviderId, Provider> = {
  google: {
    callback: '/api/google/callback',
    tab: 'account',
    step: 'more',
    async authorize(secrets, redirectUri, purpose) {
      const app = await googleApp();
      if (!app) return null;
      const scope = purpose.kind !== 'connect' ? null : purpose.calendar ? CALENDAR_SCOPE : purpose.drive ? DRIVE_SCOPE : null;
      if (purpose.kind !== 'connect' || !scope) return googleUrl(app, secrets, redirectUri);
      const { userId } = purpose;
      const known = await prisma.identity.findUnique({ where: { userId_provider: { userId, provider: 'google' } }, select: { subject: true } });
      return googleUrl(app, secrets, redirectUri, { scope, subject: known?.subject });
    },
    async whoIsIt(query, secrets, redirectUri) {
      const app = await googleApp();
      if (!app) return noApp;
      const answer = await whoIsIt(app, query, secrets, redirectUri);
      return answer.kind === 'ok' ? { kind: 'ok', login: { account: answer, grant: answer.grant } } : answer;
    },
  },
  spotify: {
    callback: SPOTIFY_CALLBACK,
    tab: 'spotify',
    step: 'artists',
    async authorize({ state }, redirectUri, purpose) {
      const app = await spotifyApp();
      // Whoever joins or connects has to see whose account it is: the browser may be somebody else's.
      return app && spotifyUrl(app, SCOPES, redirectUri, state, purpose.kind !== 'sign-in' || purpose.ask);
    },
    async whoIsIt(query, _, redirectUri) {
      const app = await spotifyApp();
      if (!app) return noApp;
      const answer = await logIn(app, query.get('code') ?? '', redirectUri);
      if (answer.kind !== 'ok') return { kind: answer.kind === 'refused' ? 'refused' : 'failed', detail: answer.detail };
      const { accountId, name } = answer.value;
      return { kind: 'ok', login: { account: { subject: accountId, name }, spotify: answer.value } };
    },
  },
};

const nowSec = () => Math.floor(Date.now() / 1000);
const cookieName = (id: ProviderId) => `${id}-login`;
const box = (id: ProviderId) => `oauth-${id}`;

function readCookie(id: ProviderId, request: NextRequest): { purpose: Purpose; secrets: Secrets } | null {
  const text = open(request.cookies.get(cookieName(id))?.value ?? '', box(id));
  if (!text) return null;
  const { until, ...flow } = JSON.parse(text);
  return until > nowSec() ? flow : null;
}

/** Relative: behind the proxy this server doesn't know its own address. */
const goTo = (location: string) => new NextResponse(null, { status: 303, headers: { Location: location } });

/** The tab of the settings that has it. */
const tabOf = (id: ProviderId, purpose: Purpose) => (purpose.kind !== 'connect' ? PROVIDERS[id].tab : purpose.calendar ? 'calendar' : purpose.drive ? 'backup' : PROVIDERS[id].tab);

/** Back to where they came from, which says how it ended, if it says anything. */
function sayIt(id: ProviderId, purpose: Purpose, ending?: Ending): NextResponse {
  if (purpose.kind === 'connect' && purpose.setup) return goTo(`/welcome?${new URLSearchParams({ step: PROVIDERS[id].step, ...(ending && { [id]: ending }) })}`);
  if (purpose.kind === 'connect') return goTo(`/settings?${new URLSearchParams({ tab: tabOf(id, purpose), ...(ending && { [id]: ending }) })}`);
  const said = new URLSearchParams(ending && { problem: ending, with: id });
  if (purpose.kind === 'join') {
    said.set('username', purpose.username);
    return goTo(`/invite/${encodeURIComponent(purpose.invite)}?${said}`);
  }
  // Nobody here has this account. After signing in with the password they can connect it at once.
  said.set('callbackUrl', ending === 'unknown' ? `/settings?tab=${PROVIDERS[id].tab}` : purpose.callbackUrl);
  return goTo(`/login?${said}`);
}

async function session(): Promise<number | null> {
  const user = (await auth())?.user;
  return user ? parseInt(user.id) : null;
}

/** What is wrong with this name for a new user; null: nothing. */
async function nameProblem(username: string): Promise<Ending | null> {
  if (usernameProblem(username)) return 'length';
  return (await prisma.user.findUnique({ where: { username }, select: { id: true } })) ? 'name' : null;
}

/** GET /api/<provider>/connect: `?to=sign-in&callbackUrl=`, `?invite=&username=`, or neither: connect it to whoever is signed in (`?to=setup`: who is in the middle of the setup, `?to=calendar`: with the calendar "Concerts", `?to=drive`: with a copy of the backup). */
export async function begin(id: ProviderId, request: NextRequest): Promise<NextResponse> {
  const query = new URL(request.url).searchParams;
  const invite = query.get('invite');
  let purpose: Purpose;
  if (invite !== null) {
    purpose = { kind: 'join', invite: invite.slice(0, 100), username: (query.get('username') ?? '').trim().slice(0, 200) };
    // Whoever is signed in would get a second profile. The page says so, and also if the invitation is over.
    if ((await session()) !== null || !(await openInvite(purpose.invite, nowSec()))) return sayIt(id, purpose);
    // Looked at again when they come back. Now it saves them the way.
    const problem = await nameProblem(purpose.username);
    if (problem) return sayIt(id, purpose, problem);
  } else if (query.get('to') === 'sign-in') {
    const callbackUrl = safeCallbackUrl(query.get('callbackUrl') ?? '/');
    purpose = { kind: 'sign-in', callbackUrl: callbackUrl.length > LONGEST_CALLBACK ? '/' : callbackUrl, ask: query.get('ask') === '1' };
  } else {
    const userId = await session();
    purpose = { kind: 'connect', userId: userId ?? 0, setup: query.get('to') === 'setup', calendar: id === 'google' && query.get('to') === 'calendar', drive: id === 'google' && query.get('to') === 'drive' };
    if (userId === null) return goTo(`/login?${new URLSearchParams({ callbackUrl: purpose.setup ? `/welcome?step=${PROVIDERS[id].step}` : `/settings?tab=${tabOf(id, purpose)}` })}`);
  }

  // Only our own pages begin it: another site could sign somebody in without their asking for it.
  if (request.headers.get('sec-fetch-site') === 'cross-site') return sayIt(id, purpose);

  const provider = PROVIDERS[id];
  const origin = publicOrigin(request.headers);
  const secrets = newSecrets();
  const url = await provider.authorize(secrets, origin + provider.callback, purpose);
  if (!url) return sayIt(id, purpose, 'failed');
  const response = NextResponse.redirect(url, 303);
  response.cookies.set(cookieName(id), seal(JSON.stringify({ purpose, secrets, until: nowSec() + MINUTES * 60 }), box(id)), {
    httpOnly: true, sameSite: 'lax', secure: origin.startsWith('https:'), path: provider.callback, maxAge: MINUTES * 60,
  });
  return response;
}

/** GET /api/<provider>/callback: back from there, with a code or with a no. */
export async function finish(id: ProviderId, request: NextRequest): Promise<NextResponse> {
  const flow = readCookie(id, request);
  let response: NextResponse;
  if (!flow) {
    // Too late, or a link somebody else has made.
    const userId = await session();
    // Whoever is at the step that offers it has come from there (#359).
    response = userId === null
      ? sayIt(id, { kind: 'sign-in', callbackUrl: '/', ask: false }, 'late')
      : sayIt(id, { kind: 'connect', userId, setup: (await getSetup(userId)) === PROVIDERS[id].step }, 'failed');
  } else {
    response = await end(id, request, flow.purpose, flow.secrets).catch((e) => {
      console.error(`[sign-in] ${id}, ${flow.purpose.kind} failed:`, e);
      return sayIt(id, flow.purpose, 'failed');
    });
  }
  response.cookies.set(cookieName(id), '', { path: PROVIDERS[id].callback, maxAge: 0 });
  return response;
}

async function end(id: ProviderId, request: NextRequest, purpose: Purpose, secrets: Secrets): Promise<NextResponse> {
  const query = new URL(request.url).searchParams;
  if (query.get('state') !== secrets.state) return sayIt(id, purpose, 'failed');
  if (!query.get('code')) return sayIt(id, purpose, query.get('error') === 'access_denied' ? 'denied' : 'failed');
  // Somebody else has signed in on this browser meanwhile: it isn't their account.
  const here = purpose.kind === 'sign-in' ? null : await session();
  if (purpose.kind === 'connect' && here !== purpose.userId) return sayIt(id, purpose, 'failed');
  if (purpose.kind === 'join' && here !== null) return sayIt(id, purpose);

  const answer = await PROVIDERS[id].whoIsIt(query, secrets, publicOrigin(request.headers) + PROVIDERS[id].callback);
  if (answer.kind !== 'ok') {
    console.warn(`[sign-in] ${id}, ${purpose.kind}: ${answer.detail}`);
    return sayIt(id, purpose, answer.kind);
  }
  const { account, spotify, grant } = answer.login;
  if (purpose.kind === 'connect' && purpose.calendar) return sayIt(id, purpose, await connectCalendar(purpose.userId, account, grant, publicOrigin(request.headers)));
  if (purpose.kind === 'connect' && purpose.drive) return sayIt(id, purpose, await connectDrive(purpose.userId, account, grant, publicOrigin(request.headers)));
  if (purpose.kind === 'connect') return sayIt(id, purpose, (await keep(purpose.userId, id, account, spotify)) ? 'connected' : 'taken');

  let userId = (await whose(id, account.subject))?.userId;
  let to = purpose.kind === 'sign-in' ? purpose.callbackUrl : '/';
  if (userId === undefined) {
    if (purpose.kind === 'sign-in') return sayIt(id, purpose, 'unknown');
    const joined = await join(purpose.invite, purpose.username, id, account, nowSec());
    if (joined.kind !== 'joined') return sayIt(id, purpose, joined.kind === 'name' ? 'name' : undefined);
    userId = joined.userId;
    to = '/welcome';
  }
  try {
    await signIn('identity', { ticket: await ticketFor(userId), redirect: false, redirectTo: '/' });
  } catch (e) {
    // Whoever has just joined has a profile and no invitation any more: the sign-in page is the place to try again.
    console.error(`[sign-in] ${id}: no session for user ${userId}:`, e);
    return sayIt(id, { kind: 'sign-in', callbackUrl: to, ask: false }, 'failed');
  }
  // Signed in is signed in, whatever comes of the rest.
  try {
    if (spotify && (await renew(userId, spotify))) await look(userId);
  } catch (e) {
    console.error(`[job=spotify] user ${userId} failed:`, e);
  }
  return goTo(to);
}

/** False: the account is another user's here. */
async function keep(userId: number, id: ProviderId, account: Account, spotify?: SpotifyLogin): Promise<boolean> {
  if (!spotify) return linkAccount(userId, id, account, nowSec());
  if (!(await connect(userId, spotify))) return false;
  await look(userId);
  return true;
}

/** The first look at what they play. The connection stands, whatever comes of it. */
const look = (userId: number) => collectPlays(userId).then(() => recountPlays(userId)).then(() => readTop(userId)).catch((e) => console.error(`[job=spotify] user ${userId} failed:`, e));
