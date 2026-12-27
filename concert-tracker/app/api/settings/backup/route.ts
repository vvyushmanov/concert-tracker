import { gunzip } from 'zlib';
import { promisify } from 'util';
import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { exportBackup } from '@/lib/backup/export';
import { NotABackup, readBackup } from '@/lib/backup/format';
import { importBackup, IngestBusy } from '@/lib/backup/import';
import { MAX_BYTES, MAX_PACKED, TOO_LARGE } from '@/lib/backup/pack';
import { alone, Busy } from '@/lib/backup/turn';
import { codeOf } from '@/lib/codeOf';
import { concertDayKey } from '@/lib/concertDates';
import { NoCopy, readCopy } from '@/lib/driveBackup/account';
import { searchSoon } from '@/lib/concertSearch/soon';
import { kickFlights } from '@/lib/flights/job';
import { kickCalendar } from '@/lib/googleCalendar/sync';
import { enrichUserMetadata } from '@/lib/metadataJobs';

export const dynamic = 'force-dynamic';

const problem = (error: string, status: number) => NextResponse.json({ error }, { status });
const BUSY = 'Another backup is being made or read at this moment. Try again in a minute.';

/** GET /api/settings/backup → the signed-in user's backup as a file (lib/backup/format.ts). */
export async function GET() {
  const session = await auth();
  if (!session?.user) return problem('Unauthorized', 401);
  const userId = parseInt(session.user.id);
  try {
    const { madeAt, text } = await alone(async () => {
      const backup = await exportBackup(userId);
      return { madeAt: backup.madeAt, text: JSON.stringify(backup) };
    });
    return new NextResponse(text, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="concert-tracker-${concertDayKey(madeAt)}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    if (e instanceof Busy) return problem(BUSY, 409);
    console.error(`[backup] user ${userId}: export failed: ${codeOf(e)}`);
    return problem("The backup couldn't be made. Try again in a minute.", 500);
  }
}

/** The file in the request, or why there is none. */
async function sent(request: Request): Promise<string | NextResponse> {
  // Longer ones arrive cut off, so the length they had counts
  if (Number(request.headers.get('content-length') ?? 0) > MAX_PACKED) return problem(TOO_LARGE, 413);
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > MAX_PACKED) return problem(TOO_LARGE, 413);
  try {
    return (await promisify(gunzip)(body, { maxOutputLength: MAX_BYTES })).toString('utf8');
  } catch (e) {
    return codeOf(e) === 'ERR_BUFFER_TOO_LARGE' ? problem(TOO_LARGE, 413) : problem("The file didn't arrive whole. Try again.", 400);
  }
}

/**
 * POST /api/settings/backup, body: such a file, gzipped (lib/backup/pack.ts) → what it changed
 * (Outcome of lib/backup/import.ts). `?dry=1`: what it would change; nothing is written.
 * `?copy=<id>&md5=<…>` instead of a body: a copy on the user's Google Drive, as ./drive/copies has it.
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) return problem('Unauthorized', 401);
  const userId = parseInt(session.user.id);
  const query = new URL(request.url).searchParams;
  const dry = query.get('dry') === '1';
  const copy = query.get('copy');
  try {
    // Outside of the turn: nobody waits for somebody else's Google Drive
    const fromDrive = copy === null ? null : await readCopy(userId, copy, query.get('md5') ?? '');
    const outcome = await alone(async () => {
      const text = fromDrive ?? (await sent(request));
      return typeof text === 'string' ? importBackup(userId, readBackup(text), { admin: session.user.role === 'ADMIN', dry }) : text;
    });
    if (outcome instanceof NextResponse) return outcome;
    if (!dry) {
      if (outcome.artists.added > 0) enrichUserMetadata(userId);
      kickFlights();
      void searchSoon();
      kickCalendar(userId);
      console.log(`[backup] user ${userId}: imported`);
    }
    return NextResponse.json(outcome);
  } catch (e) {
    if (e instanceof Busy) return problem(BUSY, 409);
    if (e instanceof NoCopy) return problem(e.message, 409);
    if (e instanceof NotABackup) return problem(e.message, 400);
    console.error(`[backup] user ${userId}: ${dry ? 'preview' : 'import'} failed: ${codeOf(e)}`);
    if (dry) return problem("The file couldn't be compared with what is here. Try again in a minute.", 500);
    const why = e instanceof IngestBusy ? 'Concerts from the source are being stored at this moment.' : 'It broke off.';
    return problem(`${why} What was stored until then is right: choose the same file again in a few minutes for the rest.`, e instanceof IngestBusy ? 503 : 500);
  }
}
