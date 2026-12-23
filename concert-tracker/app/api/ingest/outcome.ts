/**
 * What becomes of an ingest batch after ingest_json.py has run on it.
 *
 * ingest_json.py writes what it can and reports every record it did not write,
 * with the record's index in the input and why (`rejected`). A rejected record is
 * never dropped: the batch keeps exactly the rejected records, with the reasons,
 * and either goes back to the queue (a write failed; a retry may work) or stops as
 * PARTIAL (only invalid records left, or out of attempts) until someone fixes the
 * cause and requeues it (POST /api/ingest/retry).
 *
 * `skipped` is only a count: listings the source has no lineup for yet. They are
 * not rejections and are not kept; the next crawl sends them again (#81).
 *
 * Pure (no Prisma, no I/O) so the rules are unit-tested.
 */

export type RejectionKind = 'invalid' | 'failed';

export interface Rejection {
  index: number;
  event_url: string | null;
  event_name: string | null;
  reason: string;
  kind: RejectionKind;
}

export interface BatchUpdate {
  status: 'DONE' | 'PENDING' | 'PARTIAL';
  payload: string;
  received: number;
  attempts: number;
  result: string;
  error: string | null;
  startedAt: null;
  finishedAt: number | null;
}

/** The writer's reason for a record without performers (NO_LINEUP in database/writer.py). */
export const NO_LINEUP = 'no performers';

/** Rejections stored in `result` are capped; the payload keeps every record. */
export const MAX_STORED_REJECTIONS = 20;
// result is a TEXT column (64 KB): 20 rejections × 3 fields × 200 chars × 4 bytes fit.
const MAX_FIELD_LENGTH = 200;
const MAX_RESULT_BYTES = 60_000; // under MariaDB TEXT's 65,535
const clip = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, MAX_FIELD_LENGTH) : null);
const MAX_ERROR_LENGTH = 1000;

/** The `rejected` list from an INGEST_RESULT, checked. Throws if it is missing or malformed. */
export function parseRejected(result: Record<string, unknown>, received: number): Rejection[] {
  const raw = result.rejected;
  if (!Array.isArray(raw)) throw new Error('INGEST_RESULT has no rejected list');
  const seen = new Set<number>();
  return raw.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const index = o.index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= received || seen.has(index)) {
      throw new Error(`INGEST_RESULT rejected[${i}] has a bad index: ${JSON.stringify(index)}`);
    }
    seen.add(index);
    return {
      index,
      event_url: clip(o.event_url),
      event_name: clip(o.event_name),
      reason: clip(o.reason) || 'no reason given',
      kind: o.kind === 'invalid' ? 'invalid' : 'failed',
    };
  });
}

/** "2 of 3 not written: KeyError: x (×2)" — reasons grouped, most frequent first. */
export function summarizeRejections(rejected: Rejection[], total: number): string {
  const counts = new Map<string, number>();
  for (const r of rejected) counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
  const parts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([reason, n]) => (n > 1 ? `${reason} (×${n})` : reason));
  return `${rejected.length} of ${total} not written: ${parts.join('; ')}`.slice(0, MAX_ERROR_LENGTH);
}

/**
 * The row update for a batch whose ingest_json.py run finished with `result`.
 * `payload` is the JSON array that run was given; `attempts` the tries before it.
 * `keepPage`: a page that was stored at the first try stays as it came (lib/ingestSwitch.ts).
 * After a retry the payload is not the whole page any more.
 */
export function planBatchUpdate(args: {
  result: Record<string, unknown>;
  payload: string;
  attempts: number;
  maxAttempts: number;
  now: number;
  keepPage?: boolean;
}): BatchUpdate {
  const { result, payload, attempts, maxAttempts, now, keepPage = false } = args;
  const records: unknown = JSON.parse(payload);
  if (!Array.isArray(records)) throw new Error('batch payload is not a JSON array');
  // In input order, so the kept payload below keeps the scraped order.
  const rejected = parseRejected(result, records.length).sort((a, b) => a.index - b.index);

  // Stored indexes point into the payload the row keeps (the kept records), so
  // `result.rejected[i]` explains `payload[i]`.
  const stored = {
    ...result,
    rejected: rejected.slice(0, MAX_STORED_REJECTIONS).map((r, i) => ({ ...r, index: i })),
    ...(rejected.length > MAX_STORED_REJECTIONS ? { rejectedTotal: rejected.length } : {}),
  };

  // Fit the TEXT column by encoded size (JSON escapes can grow a string 6×):
  // drop stored details from the end until it fits; the payload still has all.
  let resultJson = JSON.stringify(stored);
  while (Buffer.byteLength(resultJson, 'utf8') > MAX_RESULT_BYTES && stored.rejected.length > 0) {
    stored.rejected.pop();
    resultJson = JSON.stringify({ ...stored, rejectedTotal: rejected.length });
  }

  if (rejected.length === 0) {
    // Everything written: the payload is dead weight (~25 KB a page).
    return {
      status: 'DONE', payload: keepPage && attempts === 0 ? payload : '', received: records.length, attempts,
      result: resultJson, error: null, startedAt: null, finishedAt: now,
    };
  }

  // Keep exactly the records that weren't written. The next run indexes into
  // this smaller array, so its rejections line up with it. "No lineup" is only a
  // rejection when most of the page had none; the smaller array can't show that
  // any more, so the record says it itself (the writer reads _lineups_missing).
  const kept = rejected.map((r) => {
    const record: unknown = records[r.index];
    return r.reason === NO_LINEUP && record && typeof record === 'object' && !Array.isArray(record)
      ? { ...record, _lineups_missing: true }
      : record;
  });
  const nextAttempts = attempts + 1;
  const retry = rejected.some((r) => r.kind === 'failed') && nextAttempts < maxAttempts;
  return {
    status: retry ? 'PENDING' : 'PARTIAL',
    payload: JSON.stringify(kept),
    received: kept.length,
    attempts: nextAttempts,
    result: resultJson,
    error: summarizeRejections(rejected, records.length),
    startedAt: null,
    finishedAt: retry ? null : now,
  };
}
