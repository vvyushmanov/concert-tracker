import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { searchPlaces } from '@/lib/placeSearch';

export const dynamic = 'force-dynamic';

const MAX_QUERY = 100;

/** Cities a name may mean: `?q=lisbon` → `{ outcome, places: [{ name, lat, lon }] }` (see lib/placeSearch.ts). */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const q = (new URL(request.url).searchParams.get('q') ?? '').trim();
  if (q.length < 2 || q.length > MAX_QUERY) {
    return NextResponse.json({ error: `The name must be 2 to ${MAX_QUERY} characters long` }, { status: 400 });
  }
  return NextResponse.json(await searchPlaces(q));
}
