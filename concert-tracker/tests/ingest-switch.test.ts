/** The ingest worker's on/off switch (lib/ingestSwitch.ts). No database. */
import { workerEnabled } from '../lib/ingestSwitch';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

check(workerEnabled({}) === true, 'unset: on');
check(workerEnabled({ INGEST_WORKER_ENABLED: 'true' }) === true, '"true": on');
check(workerEnabled({ INGEST_WORKER_ENABLED: 'false' }) === false, '"false": off');
check(workerEnabled({ INGEST_WORKER_ENABLED: ' FALSE ' }) === false, '" FALSE ": off');
check(workerEnabled({ INGEST_WORKER_ENABLED: '0' }) === true, 'anything but "false" (here "0"): on, so a typo never stops production');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
