import { auth } from '@/auth';
import { NextResponse } from 'next/server';

export default auth((req) => {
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

// Everything but the files of the build.
export const config = {
  matcher: ['/((?!_next/static/|_next/image|favicon\\.ico$).*)'],
};
