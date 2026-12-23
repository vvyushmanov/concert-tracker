/**
 * Integration test for what the ingest worker does when a run goes wrong (#65): a script that
 * hangs must not stop the queue, and only the run that holds a batch may write what became of it.
 * A shell script plays ingest_json.py. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/ingest-worker.test.ts
 */
import './require-test-db';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { IngestBatchStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';

const dir = mkdtempSync(join(tmpdir(), 'ingest-worker-test-'));
process.env.PYTHON_BIN = '/bin/sh'; // both are read when lib/runScript.ts is imported
process.env.SCRIPTS_DIR = dir;
// What a run does is written in its payload. "waits" ones end when the test says so
writeFileSync(join(dir, 'ingest_json.py'), `
case "$(cat "$2")" in
  *hangs*) trap "" TERM; i=0; while [ $i -lt 1800 ]; do sleep 0.05; i=$((i+1)); done;; # longer than the test waits
  *waits*) touch running; while [ ! -e go ]; do sleep 0.02; done;;
esac
case "$(cat "$2")" in *fails*) echo "ERROR [x]: no" >&2; exit 1;; esac
echo 'INGEST_RESULT {"received": 1, "new": 0, "rejected": []}'
`);

const P = 'test-ingest-worker-';
const now = Math.floor(Date.now() / 1000);
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

/** Batches in the order they are given, the first one the oldest. */
const queue = (...batches: { id: string; does?: string; status?: IngestBatchStatus; startedAt?: number }[]) =>
  prisma.ingestBatch.createMany({
    data: batches.map(({ id, does = 'works', status = 'PENDING', startedAt }, i) => ({
      batchId: P + id, status, startedAt, received: 1, payload: JSON.stringify([{ does }]), createdAt: now - 1000 + i,
    })),
  });
const row = (id: string) => prisma.ingestBatch.findUniqueOrThrow({ where: { batchId: P + id } });
const cleanup = () => prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
const until = async (what: () => boolean) => {
  for (let i = 0; i < 500 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
};

async function main() {
  const { drainLoop } = await import('@/app/api/ingest/worker');
  const { DEADLINE_S, GRACE } = await import('@/lib/runScript');
  await cleanup(); // of a run that was cut off

  console.log('— a script that hangs and ignores SIGTERM —');
  await queue({ id: 'hung', does: 'hangs' }, { id: 'next' });
  DEADLINE_S['ingest_json.py'] = 1;
  GRACE.seconds = 0.3;
  const start = Date.now();
  await drainLoop();
  const [hung, next] = [await row('hung'), await row('next')];
  check(next.status === 'DONE', `the batch after it is done (${next.status}, ${Date.now() - start} ms for both)`);
  check(hung.status === 'PENDING' && hung.attempts === 1 && hung.payload !== '' && /stopped after/.test(hung.error ?? ''),
    `it counts one attempt and is tried again later (${hung.status}, ${hung.attempts}, ${hung.error})`);
  await cleanup();
  DEADLINE_S['ingest_json.py'] = 60;

  console.log('— a run whose batch was taken over —');
  const theirs = {
    'is running it': { status: 'PROCESSING', startedAt: now + 300 },
    'has done it': { status: 'DONE', startedAt: null, finishedAt: now + 300, payload: '', result: '{}' },
  } as const;
  for (const [how, data] of Object.entries(theirs)) {
    for (const does of ['waits, then works', 'waits, then fails']) {
      for (const f of ['running', 'go']) rmSync(join(dir, f), { force: true });
      await queue({ id: 'taken', does });
      const drain = drainLoop();
      await until(() => existsSync(join(dir, 'running')));
      await prisma.ingestBatch.update({ where: { batchId: `${P}taken` }, data });
      const before = JSON.stringify(await row('taken'));
      writeFileSync(join(dir, 'go'), '');
      await drain;
      const after = JSON.stringify(await row('taken'));
      check(after === before, `another run ${how}, this one ${does}: the batch stays as it was${after === before ? '' : ` (${after})`}`);
      await cleanup();
    }
  }

  console.log('— a batch of a process that is gone —');
  await queue({ id: 'recent', status: 'PROCESSING', startedAt: now - 4 * 60 }, { id: 'orphan', status: 'PROCESSING', startedAt: now - 6 * 60 });
  await drainLoop();
  const [recent, orphan] = [await row('recent'), await row('orphan')];
  check(recent.status === 'PROCESSING' && orphan.status === 'DONE', `is taken back after five minutes, not before (${recent.status}, ${orphan.status})`);
  check(orphan.payload === '', 'the page is deleted once it is stored');
  await cleanup();

  console.log('— pages that are kept (#71) —');
  process.env.INGEST_KEEP_PAYLOAD_DAYS = '3';
  const DAY = 24 * 3600;
  await queue({ id: 'new' }, { id: 'young', status: 'DONE' }, { id: 'old', status: 'DONE' }, { id: 'failed', status: 'PARTIAL' }, { id: 'rest' });
  // One record of it had failed, and an admin pressed "Retry all"
  await prisma.ingestBatch.update({ where: { batchId: `${P}rest` }, data: { result: '{"rejected":[{"index":0}]}' } });
  for (const [id, days] of [['young', 2], ['old', 4], ['failed', 4]] as const) {
    await prisma.ingestBatch.update({ where: { batchId: P + id }, data: { finishedAt: now - days * DAY } });
  }
  const kept = async () => (await Promise.all(['new', 'young', 'old', 'failed', 'rest'].map(row))).filter((b) => b.payload !== '').map((b) => b.batchId.slice(P.length)).join();
  await drainLoop();
  check((await kept()) === 'new,young,failed' && (await row('new')).status === 'DONE', `for three days (${await kept()})`);
  check((await row('rest')).status === 'DONE', 'but not what was left of a page');
  delete process.env.INGEST_KEEP_PAYLOAD_DAYS;
  await queue({ id: 'later' });
  await drainLoop();
  check((await kept()) === 'failed', `without the setting they go, and never what waits for a retry (${await kept()})`);
}

// What must not happen here is a wait without an end. Not unref(): with nothing left to wait for, Node
// would end with 0.
setTimeout(() => {
  process.stderr.write('  ❌ still waiting after a minute\n');
  process.exit(1);
}, 60_000);

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    rmSync(dir, { recursive: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
