import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getSpotifyState } from '@/lib/spotify/account';
import { finishHistory, MOST_PLAYS, storePart } from '@/lib/spotify/history';
import type { Part } from '@/lib/spotify/historyFile';

export const dynamic = 'force-dynamic';

const isTime = (at: unknown): at is number => Number.isInteger(at) && (at as number) > 1_100_000_000 && (at as number) < Date.now() / 1000 + 86_400;
function isPart(p: any): p is Part {
  return isTime(p?.from) && isTime(p.to) && p.from <= p.to
    && Array.isArray(p.artists) && p.artists.every((name: unknown) => typeof name === 'string' && name.trim() !== '' && name.length <= 255)
    && Array.isArray(p.plays) && p.plays.length <= MOST_PLAYS
    && p.plays.every((row: unknown) => Array.isArray(row) && Number.isInteger(row[0]) && row[0] >= p.from && row[0] <= p.to
      && Number.isInteger(row[1]) && row[1] >= 0 && row[1] < p.artists.length && typeof row[2] === 'string' && /^([0-9A-Za-z]{22}|local)$/.test(row[2]));
}

/**
 * One part of the user's history file (#180), read by their browser (lib/spotify/historyFile.ts).
 * `?end=1` without a body, after the last part: count them. Answers with the state for the settings.
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  if (new URL(request.url).searchParams.get('end') === '1') {
    await finishHistory(userId);
    return NextResponse.json(await getSpotifyState(userId));
  }
  const part: unknown = await request.json().catch(() => null);
  if (!isPart(part)) return NextResponse.json({ error: 'from, to, artists and plays are required' }, { status: 400 });
  await storePart(userId, part);
  return NextResponse.json({ stored: part.plays.length });
}
