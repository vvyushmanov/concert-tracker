import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { searchByHand } from '@/lib/concertSearch/job';
import { searchSettings } from '@/lib/concertSearch/settings';
import { runsHere } from '@/lib/jobRuns';

/** So many questions at once by hand: the day's and the month's limits hold besides. */
const MOST = 100;

/** Admin only: ask about the next artists now, `{ "most": 5 }` of them at most. In the background; the page says how it ended. It costs money. */
export async function POST(request: Request) {
  if ((await auth())?.user.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  const most: unknown = (await request.json().catch(() => null))?.most;
  if (typeof most !== 'number' || !Number.isInteger(most) || most < 1 || most > MOST) {
    return NextResponse.json({ error: `The number of artists is from 1 to ${MOST}` }, { status: 400 });
  }
  const { key, mode } = await searchSettings();
  if (!key || mode === 'off') return NextResponse.json({ error: 'The search is off. Turn it on in the global settings.' }, { status: 409 });
  if (runsHere('search').some((r) => r.scope === undefined)) return NextResponse.json({ error: 'A search is running already.' }, { status: 409 });
  void searchByHand(most).catch((e) => console.error('[search]', e));
  return NextResponse.json({ started: true }, { status: 202 });
}
