/**
 * What a job's lines in the server log have in common (lib/jobLog.ts). How a run's row is written is in
 * job-runs.test.ts. No database.
 */
import { stripAnsi, redact, jobTag } from '../lib/jobLog';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

check(stripAnsi('\x1b[91mERROR\x1b[0m [x]: y') === 'ERROR [x]: y', 'ANSI removed');
check(redact('via http://u:p@1.2.3.4:80 ok') === 'via http://***@1.2.3.4:80 ok', 'proxy credentials masked');
check(redact('?api_key=abc&x=1') === '?api_key=***&x=1', 'api_key masked');
check(redact('see https://example.org/a?b=c') === 'see https://example.org/a?b=c', 'plain URL untouched');

check(/^\[job=metadata id=[0-9a-f]{6}\]$/.test(jobTag('metadata')), 'a job without an id gets one');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
