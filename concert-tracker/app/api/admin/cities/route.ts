import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { betweenBatches } from '@/app/api/ingest/worker';
import type { RunResult } from '@/lib/jobRuns';
import { regroup } from '@/lib/regroup';

/**
 * Admin only: regroup the cities as the Deliveries page has listed it, `{ "keys": ["…", …] }`, one key per change.
 * One that has changed since is left alone.
 */
export async function POST(request: Request) {
  if ((await auth())?.user.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  const keys: unknown = (await request.json().catch(() => null))?.keys;
  if (!Array.isArray(keys) || keys.length === 0 || !keys.every((k) => typeof k === 'string')) {
    return NextResponse.json({ error: 'Body must be {"keys": ["…", …]}' }, { status: 400 });
  }
  let result: RunResult | null = null;
  const free = await betweenBatches(async () => { result = await regroup(keys); });
  if (!free || !result) return NextResponse.json({ error: 'The app is writing concerts. Try again in a minute.' }, { status: 409 });
  const { outcome, summary, error } = result as RunResult;
  return NextResponse.json({ outcome, summary, error });
}
