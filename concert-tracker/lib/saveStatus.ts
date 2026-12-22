/** Save the user's own state on a concert (#35) from the browser. */
import type { ConcertStatus } from './concertStatus';
import { rememberSaved } from './savedMarks';

export interface ConcertChange {
  status?: ConcertStatus;
  notes?: string | null;
  isPrivate?: boolean;
}

/**
 * Every change goes through here, so that a list Next.js brings back from its
 * cache knows of it (lib/savedMarks.ts). Resolves to the concert as the server
 * has it now; throws when the change was not saved.
 */
export async function saveConcert(concertId: number, change: ConcertChange) {
  const readAt = performance.now();
  const response = await fetch(`/api/concerts/${concertId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const concert = await response.json();
  // The image before #35 answers 200 and ignores `status` (a rollout, a rollback).
  if (change.status !== undefined && concert.status !== change.status) throw new Error('the server did not take the status');
  rememberSaved(
    { id: concert.id, status: concert.status, notes: concert.notes, isPrivate: concert.isPrivate, readAt },
    Object.keys(change) as (keyof ConcertChange)[]
  );
  return concert;
}

export const saveConcertStatus = (concertId: number, status: ConcertStatus) => saveConcert(concertId, { status });
