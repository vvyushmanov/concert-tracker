import { auth } from '@/auth';
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';

const gate = auth((req) => {
  const { pathname } = req.nextUrl;
  const session = req.auth;

  // Always allow login and auth routes. The /api/ingest* endpoints are the
  // headless scraper-agent's surface (POST /api/ingest, GET /api/ingest/status):
  // they are NOT NextAuth sessions — they authenticate with a constant-time
  // bearer token (INGEST_TOKEN), so they must bypass session gating.
  // The ways to Google and Spotify and back are how a session begins, and so is an invitation (#196):
  // each checks for itself who may do what (lib/oauth/flow.ts).
  if (
    pathname.startsWith('/login') ||
    pathname.startsWith('/invite/') ||
    pathname.startsWith('/api/auth') ||
    /^\/api\/(google|spotify)\/(connect|callback)$/.test(pathname) ||
    pathname === '/api/ingest' ||
    pathname.startsWith('/api/ingest/')
  ) {
    return NextResponse.next();
  }

  // An API route answers its caller, never with another page: `fetch` follows a redirect, and the 200 of the
  // sign-in page looks like a yes. Some pages show the error as it is. But a pressed link to one (a concert's
  // calendar file) opens in place of the app: a person gets the page.
  const api = pathname.startsWith('/api/') && req.headers.get('sec-fetch-mode') !== 'navigate';

  // All other routes require authentication
  if (!session) {
    if (api) return NextResponse.json({ error: 'Your session is over. Sign in again.' }, { status: 401 });
    const loginUrl = new URL('/login', req.url);
    // The query too: a shared link (`/?concert=123&cc=fr`) opens after sign-in.
    loginUrl.searchParams.set('callbackUrl', pathname + req.nextUrl.search);
    return NextResponse.redirect(loginUrl);
  }

  // Admin-only routes
  const adminRoutes = ['/admin', '/api/settings/global', '/api/settings/audit'];
  const isAdminRoute = adminRoutes.some(route => pathname.startsWith(route));
  
  if (isAdminRoute && session.user.role !== 'ADMIN') {
    if (api) return NextResponse.json({ error: 'Admin only' }, { status: 403 });
    return NextResponse.redirect(new URL('/', req.url));
  }

  return NextResponse.next();
});

/**
 * NextAuth sends the session's cookie anew with every answer, good for another 30 days. Only an opened
 * page gets it here (/api/auth/session, which a tab asks when the user returns to it, sends its own).
 * What a page loads later doesn't: an answer still on its way at a sign-out would undo it. A browser asks
 * for a page with `Accept: text/html,…`; it says so more clearly in Sec-Fetch-Dest, but only over HTTPS.
 */
export default async function proxy(req: NextRequest, event: NextFetchEvent) {
  const answer = await gate(req, event as never);
  if (answer && !req.headers.get('accept')?.includes('text/html')) answer.headers.delete('set-cookie');
  return answer;
}

// Everything but the files of the build.
export const config = {
  matcher: ['/((?!_next/static/|_next/image|favicon\\.ico$).*)'],
};
