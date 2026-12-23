import type { NextRequest } from 'next/server';
import { finish } from '@/lib/oauth/flow';

export const dynamic = 'force-dynamic';

/** Back from Spotify. Open to everybody: the middleware lets it through. */
export const GET = (request: NextRequest) => finish('spotify', request);
