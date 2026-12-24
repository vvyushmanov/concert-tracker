import { gunzip } from 'zlib';
import { promisify } from 'util';
import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { exportBackup } from '@/lib/backup/export';
import { NotABackup, readBackup } from '@/lib/backup/format';
import { importBackup, IngestBusy } from '@/lib/backup/import';
import { MAX_BYTES, MAX_PACKED, TOO_LARGE } from '@/lib/backup/pack';
import { concertDayKey } from '@/lib/concertDates';
import { kickFlights } from '@/lib/flights/job';
import { kickCalendar } from '@/lib/googleCalendar/sync';
import { enrichUserMetadata } from '@/lib/metadataJobs';

export const dynamic = 'force-dynamic';

const problem = (error: string, status: number) => NextResponse.json({ error }, { status });
/** What went wrong, without the values: Prisma's messages have them, and these are notes and a passport. */
const codeOf = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : e instanceof Error ? e.name : 'unknown';
};

/** One at a time for all: a large file takes some hundred MB while it is read. The others wait a little. */
const state = ((globalThis as { __backupImport?: { busy: boolean } }).__backupImport ??= { busy: false });
const WAIT_MS = 30_000;
async function myTurn(): Promise<boolean> {
  for (const until = Date.now() + WAIT_MS; state.busy; await new Promise((resolve) => setTimeout(resolve, 100))) {
    if (Date.now() > until) return false;
  }
  return (state.busy = true);
}

/** GET /api/settings/backup → the signed-in user's backup as a file (lib/backup/format.ts). */
export async function GET() {
  const session = await auth();
  if (!session?.user) return problem('Unauthorized', 401);
  const userId = parseInt(session.user.id);
  try {
    const backup = await exportBackup(userId);
    return new NextResponse(JSON.stringify(backup), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="concert-tracker-${concertDayKey(backup.madeAt)}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    console.error(`[backup] user ${userId}: export failed: ${codeOf(e)}`);
    return problem("The backup couldn't be made. Try again in a minute.", 500);
  }
}

/**
 * POST /api/settings/backup, body: such a file, gzipped (lib/backup/pack.ts) → what it changed
 * (Outcome of lib/backup/import.ts). `?dry=1`: what it would change; nothing is written.
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) return problem('Unauthorized', 401);
  const userId = parseInt(session.user.id);
  const dry = new URL(request.url).searchParams.get('dry') === '1';
  // Longer ones arrive cut off, so the length they had counts
  if (Number(request.headers.get('content-length') ?? 0) > MAX_PACKED) return problem(TOO_LARGE, 413);
  if (!(await myTurn())) return problem('Another backup is being read at this moment. Try again in a minute.', 409);
  try {
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length > MAX_PACKED) return problem(TOO_LARGE, 413);
    let text: string;
    try {
      text = (await promisify(gunzip)(body, { maxOutputLength: MAX_BYTES })).toString('utf8');
    } catch (e) {
      return codeOf(e) === 'ERR_BUFFER_TOO_LARGE' ? problem(TOO_LARGE, 413) : problem("The file didn't arrive whole. Try again.", 400);
    }
    const outcome = await importBackup(userId, readBackup(text), { admin: session.user.role === 'ADMIN', dry });
    if (!dry) {
      if (outcome.artists.added > 0) enrichUserMetadata(userId);
      kickFlights();
      kickCalendar(userId);
      console.log(`[backup] user ${userId}: imported`);
    }
    return NextResponse.json(outcome);
  } catch (e) {
    if (e instanceof NotABackup) return problem(e.message, 400);
    console.error(`[backup] user ${userId}: ${dry ? 'preview' : 'import'} failed: ${codeOf(e)}`);
    if (dry) return problem("The file couldn't be compared with what is here. Try again in a minute.", 500);
    const why = e instanceof IngestBusy ? 'Concerts from the source are being stored at this moment.' : 'It broke off.';
    return problem(`${why} What was stored until then is right: choose the same file again in a few minutes for the rest.`, e instanceof IngestBusy ? 503 : 500);
  } finally {
    state.busy = false;
  }
}
