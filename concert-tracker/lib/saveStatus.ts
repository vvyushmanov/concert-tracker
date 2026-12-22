/** Save the user's mark on a concert (#35) from the browser. */
import type { ConcertStatus } from './concertStatus';

/** Resolves to the concert as the server has it now; throws when the mark was not saved. */
export async function saveConcertStatus(concertId: number, status: ConcertStatus) {
  const response = await fetch(`/api/concerts/${concertId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const concert = await response.json();
  // The image before #35 answers 200 and ignores `status` (a rollout, a rollback).
  if (concert.status !== status) throw new Error('the server did not take the status');
  return concert;
}
