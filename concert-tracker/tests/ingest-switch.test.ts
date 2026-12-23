/** The settings of the ingest worker (lib/ingestSwitch.ts). No database. */
import { keepPagesFor, workerEnabled, writesInTypeScript } from '../lib/ingestSwitch';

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

check(['typescript', ' TypeScript '].every((v) => writesInTypeScript({ INGEST_WRITER: v })), 'INGEST_WRITER=typescript: the new writer');
check([undefined, '', 'python', 'ts', 'true'].every((v) => !writesInTypeScript({ INGEST_WRITER: v })), 'anything else: the script');

const kept = (days?: string) => keepPagesFor({ INGEST_KEEP_PAYLOAD_DAYS: days }) / 86_400;
check([undefined, '', '0', '-1', 'yes', 'NaN'].every((v) => kept(v) === 0), 'pages are kept only for a number of days');
check(kept('3') === 3 && kept('0.5') === 0.5, 'that many');
check(kept('365') === 14 && kept('Infinity') === 14, 'at most two weeks');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
