import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { bearerOk } from '../auth';
import { kickWorker } from '../worker';

export const dynamic = 'force-dynamic';

const MAX_BATCH_IDS = 500;

/**
 * POST /api/ingest/retry — put PARTIAL and ERROR batches back in the queue,
 * once the cause of their failure is fixed. A PARTIAL batch holds only the
 * records that weren't written; an ERROR batch holds its whole payload.
 *
 * Auth: the agent's bearer token, or a signed-in admin (middleware lets every
 * /api/ingest/* path through, so the check is here).
 *
 * Body (optional): { "batchIds": ["<batchId>", ...] } — only these. Without it,
 * every PARTIAL and ERROR batch is requeued.
 */
export async function POST(request: Request) {
  const bearer = bearerOk(request);
  if (bearer !== true) {
    const session = await auth();
    if (!session || session.user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  let batchIds: string[] | undefined;
  const text = await request.text();
  if (text.trim()) {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: 'Body must be valid JSON' }, { status: 400 });
    }
    const ids = (body as Record<string, unknown> | null)?.batchIds;
    if (ids !== undefined) {
      if (!Array.isArray(ids) || ids.length > MAX_BATCH_IDS || !ids.every((id) => typeof id === 'string')) {
        return NextResponse.json(
          { error: `batchIds must be an array of at most ${MAX_BATCH_IDS} strings` },
          { status: 400 }
        );
      }
      batchIds = ids;
    }
  }

  const { count } = await prisma.ingestBatch.updateMany({
    where: { status: { in: ['PARTIAL', 'ERROR'] }, ...(batchIds ? { batchId: { in: batchIds } } : {}) },
    data: { status: 'PENDING', attempts: 0, error: null, startedAt: null, finishedAt: null },
  });
  console.log(`[ingest] ↻ requeued ${count} PARTIAL/ERROR batch(es)${batchIds ? ` of ${batchIds.length} named` : ''}`);
  if (count > 0) kickWorker();
  return NextResponse.json({ requeued: count });
}
