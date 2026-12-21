import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { bearerOk } from '../auth';
import { kickWorker } from '../worker';

export const dynamic = 'force-dynamic';

const MAX_BATCH_IDS = 500;
const USAGE = `Body must be {"batchIds": [1-${MAX_BATCH_IDS} strings]} or {"all": true}`;

/**
 * POST /api/ingest/retry — put PARTIAL and ERROR batches back in the queue,
 * once the cause of their failure is fixed. A PARTIAL batch holds only the
 * records that weren't written; an ERROR batch holds its whole payload.
 *
 * Auth: the agent's bearer token, or a signed-in admin (middleware lets every
 * /api/ingest/* path through, so the check is here).
 *
 * Body: { "batchIds": ["<batchId>", ...] } — only these; or { "all": true } —
 * every PARTIAL and ERROR batch.
 */
export async function POST(request: Request) {
  const bearer = bearerOk(request);
  if (bearer !== true) {
    const session = await auth();
    if (!session || session.user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  // Exactly one of: {"batchIds": [...]} for those batches, or {"all": true}.
  // Anything else is refused, so a typo never requeues everything.
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return NextResponse.json({ error: USAGE }, { status: 400 });
  }
  const o = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const keys = o ? Object.keys(o) : [];
  let batchIds: string[] | undefined;
  if (o && keys.length === 1 && keys[0] === 'all' && o.all === true) {
    batchIds = undefined;
  } else if (
    o && keys.length === 1 && keys[0] === 'batchIds' && Array.isArray(o.batchIds)
    && o.batchIds.length > 0 && o.batchIds.length <= MAX_BATCH_IDS
    && o.batchIds.every((id) => typeof id === 'string')
  ) {
    batchIds = o.batchIds as string[];
  } else {
    return NextResponse.json({ error: USAGE }, { status: 400 });
  }

  const { count } = await prisma.ingestBatch.updateMany({
    where: { status: { in: ['PARTIAL', 'ERROR'] }, ...(batchIds ? { batchId: { in: batchIds } } : {}) },
    data: { status: 'PENDING', attempts: 0, error: null, startedAt: null, finishedAt: null },
  });
  console.log(`[ingest] ↻ requeued ${count} PARTIAL/ERROR batch(es)${batchIds ? ` of ${batchIds.length} named` : ''}`);
  if (count > 0) kickWorker();
  return NextResponse.json({ requeued: count });
}
