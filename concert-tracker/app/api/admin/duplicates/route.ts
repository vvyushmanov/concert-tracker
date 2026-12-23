import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { betweenBatches } from '@/app/api/ingest/worker';
import { mergeDuplicates } from '@/lib/duplicates';
import type { RunResult } from '@/lib/jobRuns';

const isIds = (ids: unknown): ids is number[] => Array.isArray(ids) && ids.length > 1 && ids.every(Number.isInteger);

/**
 * Admin only: merge the shows the Deliveries page has listed, `{ "shows": [[<concert id>, ...], ...] }`.
 * One that has changed since is left alone.
 */
export async function POST(request: Request) {
  if ((await auth())?.user.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  const shows: unknown = (await request.json().catch(() => null))?.shows;
  if (!Array.isArray(shows) || shows.length === 0 || !shows.every(isIds)) {
    return NextResponse.json({ error: 'Body must be {"shows": [[id, id, ...], ...]}' }, { status: 400 });
  }
  let result: RunResult | null = null;
  const free = await betweenBatches(async () => { result = await mergeDuplicates(shows); });
  if (!free || !result) return NextResponse.json({ error: 'The app is writing concerts. Try again in a minute.' }, { status: 409 });
  const { outcome, summary, error } = result as RunResult;
  return NextResponse.json({ outcome, summary, error });
}
