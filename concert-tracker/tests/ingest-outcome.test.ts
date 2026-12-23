/** What becomes of an ingest batch after a run (app/api/ingest/outcome.ts). No database. */
import { planBatchUpdate, parseRejected, summarizeRejections, MAX_STORED_REJECTIONS } from '../app/api/ingest/outcome';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}
function throws(fn: () => unknown, frag: string, msg: string) {
  try { fn(); check(false, `${msg} (did not throw)`); }
  catch (e) { check(String((e as Error).message).includes(frag), `${msg} (threw: ${(e as Error).message})`); }
}

const recs = [{ event_url: 'u0' }, { event_url: 'u1' }, { event_url: 'u2' }];
const payload = JSON.stringify(recs);
const base = { payload, attempts: 0, maxAttempts: 4, now: 1000 };
const rej = (index: number, kind: 'invalid' | 'failed', reason = 'r') => ({ index, event_url: `u${index}`, event_name: null, reason, kind });

console.log('— all written —');
{
  const u = planBatchUpdate({ ...base, result: { new: 3, rejected: [] } });
  check(u.status === 'DONE' && u.payload === '' && u.error === null && u.finishedAt === 1000, 'DONE, payload cleared, no error');
  check(u.attempts === 0, 'attempts unchanged');
  const page = (attempts: number) => planBatchUpdate({ ...base, attempts, keepPage: true, result: { rejected: [] } });
  check(page(0).status === 'DONE' && page(0).payload === payload, 'keepPage: it stays as it came');
  check(page(1).status === 'DONE' && page(1).payload === '', 'not after a retry: that is no whole page any more');
}

console.log('— listings with no lineup yet are only counted (#81) —');
{
  const u = planBatchUpdate({ ...base, result: { new: 1, skipped: 2, rejected: [] } });
  check(u.status === 'DONE' && u.payload === '' && u.error === null, 'skipped only: DONE, nothing kept');
  check(JSON.parse(u.result).skipped === 2, 'the count is stored with the result');
  const mixed = planBatchUpdate({ ...base, result: { skipped: 1, rejected: [rej(1, 'failed')] } });
  check(mixed.status === 'PENDING' && mixed.payload === JSON.stringify([recs[1]]), 'next to a failed write: only the failed record is retried');
}

console.log('— only invalid records left —');
{
  const u = planBatchUpdate({ ...base, result: { rejected: [rej(2, 'invalid', 'no performers'), rej(0, 'invalid', 'no performers')] } });
  check(u.status === 'PARTIAL', 'PARTIAL: a retry would not help');
  check(u.payload === JSON.stringify([{ ...recs[0], _lineups_missing: true }, { ...recs[2], _lineups_missing: true }]), 'payload keeps exactly the unwritten records, in input order, marked as a page without lineups');
  const other = planBatchUpdate({ ...base, result: { rejected: [rej(1, 'invalid', 'no country')] } });
  check(other.payload === JSON.stringify([recs[1]]), 'any other rejected record is kept as it came');
  check(u.received === 2 && u.finishedAt === 1000, 'received = kept records; finished');
  check(u.error === '2 of 3 not written: no performers (×2)', `reasons summarised (${u.error})`);
  const stored = JSON.parse(u.result).rejected;
  check(stored[0].index === 0 && stored[0].event_url === 'u0' && stored[1].index === 1 && stored[1].event_url === 'u2', 'stored indexes point into the kept payload');
}

console.log('— a write failed —');
{
  const u = planBatchUpdate({ ...base, result: { rejected: [rej(1, 'failed', 'OperationalError: lost connection')] } });
  check(u.status === 'PENDING' && u.finishedAt === null, 'PENDING: retried');
  check(u.attempts === 1 && u.payload === JSON.stringify([recs[1]]), 'attempts+1, only the failed record kept');
  const last = planBatchUpdate({ ...base, attempts: 3, result: { rejected: [rej(1, 'failed')] } });
  check(last.status === 'PARTIAL' && last.attempts === 4, 'out of attempts: PARTIAL, not dropped');
}

console.log('— many rejections —');
{
  const many = Array.from({ length: 40 }, (_, i) => ({ event_url: `m${i}` }));
  const u = planBatchUpdate({ ...base, payload: JSON.stringify(many), result: { rejected: many.map((_, i) => rej(i, 'invalid')) } });
  const r = JSON.parse(u.result);
  check(r.rejected.length === MAX_STORED_REJECTIONS && r.rejectedTotal === 40, 'result caps the list, keeps the total');
  check(JSON.parse(u.payload).length === 40, 'payload still keeps every record');
}

{
  const long = 'x'.repeat(70000);
  const r = parseRejected({ rejected: [{ index: 0, event_url: long, event_name: long, reason: long }] }, 1)[0];
  check(r.event_url!.length === 200 && r.event_name!.length === 200 && r.reason.length === 200, 'stored fields clipped (result is a TEXT column)');
}

{
  const ctl = '\u0001'.repeat(200); // 6 bytes each once JSON-escaped
  const many = Array.from({ length: 20 }, (_, i) => ({ event_url: `c${i}` }));
  const rj = many.map((_, i) => ({ index: i, event_url: ctl, event_name: ctl, reason: ctl, kind: 'invalid' }));
  const u = planBatchUpdate({ ...base, payload: JSON.stringify(many), result: { rejected: rj } });
  check(Buffer.byteLength(u.result, 'utf8') <= 60000, `result fits by bytes (${Buffer.byteLength(u.result, 'utf8')})`);
  check(JSON.parse(u.result).rejectedTotal === 20 && JSON.parse(u.payload).length === 20, 'total and payload kept');
}

console.log('— a malformed result throws (the whole batch is retried, payload intact) —');
throws(() => planBatchUpdate({ ...base, result: { new: 1 } }), 'no rejected list', 'missing rejected');
throws(() => parseRejected({ rejected: [{ index: 3 }] }, 3), 'bad index', 'index out of range');
throws(() => parseRejected({ rejected: [{ index: 1 }, { index: 1 }] }, 3), 'bad index', 'duplicate index');
throws(() => parseRejected({ rejected: [{ index: '1' }] }, 3), 'bad index', 'index not a number');
throws(() => planBatchUpdate({ ...base, payload: '{}', result: { rejected: [] } }), 'not a JSON array', 'payload not an array');
check(parseRejected({ rejected: [{ index: 0, kind: 'weird' }] }, 1)[0].kind === 'failed', 'unknown kind counts as failed (retried)');
check(summarizeRejections([rej(0, 'invalid', 'a'), rej(1, 'invalid', 'b'), rej(2, 'invalid', 'b')], 5) === '3 of 5 not written: b (×2); a', 'most frequent reason first');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
