import type { NextRequest } from 'next/server';
import { begin } from '@/lib/oauth/flow';

export const dynamic = 'force-dynamic';

/** To Spotify: to connect it, to sign in, or to join (#196). Open to everybody: the middleware lets it through. */
export const GET = (request: NextRequest) => begin('spotify', request);
