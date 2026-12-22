/** Forwarding a Python job's output to the server log (lib/jobLog.ts). No database. */
import { stripAnsi, redact, lineLevel, createLineForwarder, endedWell, logJobExit, jobTag } from '../lib/jobLog';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

function capture() {
  const lines: [string, string][] = [];
  return {
    lines,
    sink: {
      error: (l: string) => lines.push(['error', l]),
      warn: (l: string) => lines.push(['warn', l]),
      log: (l: string) => lines.push(['log', l]),
    },
  };
}

check(stripAnsi('\x1b[91mERROR\x1b[0m [x]: y') === 'ERROR [x]: y', 'ANSI removed');
check(redact('via http://u:p@1.2.3.4:80 ok') === 'via http://***@1.2.3.4:80 ok', 'proxy credentials masked');
check(redact('?api_key=abc&x=1') === '?api_key=***&x=1', 'api_key masked');
check(redact('see https://example.org/a?b=c') === 'see https://example.org/a?b=c', 'plain URL untouched');
check(redact('url: https://proxy.webshare.io/api/v2/proxy/list/download/abcTOKEN/-/any/') === 'url: https://proxy.webshare.io/api/v2/proxy/list/download/***/-/any/', 'Webshare token in the URL path');

check(lineLevel('ERROR [writer]: x', 'info') === 'error', 'ERROR');
check(lineLevel('CRITICAL [x]: y', 'info') === 'error', 'CRITICAL');
check(lineLevel('WARNING [x]: y', 'info') === 'warn', 'WARNING');
check(lineLevel('INFO [x]: y', 'error') === 'info', 'a new INFO line resets');
check(lineLevel('Traceback (most recent call last):', 'info') === 'error', 'traceback header');
check(lineLevel('  File "x.py", line 1', 'error') === 'error', 'continuation keeps the level');

{
  const c = capture();
  const f = createLineForwarder('[job=ingest id=7]', { sink: c.sink, skip: (l) => l.startsWith('INGEST_RESULT ') });
  f.push('\x1b[94mINFO\x1b[0m [ingest_json]: start\nWARN');
  f.push('ING [writer]: Rejected record 2: no performers\nINGEST_RESULT {"a":1}\n');
  f.push('Traceback (most recent call last):\n  File "w.py", line 3\nValueError: bad http://u:pw@h:1\n\n');
  f.push('INFO [x]: tail without newline');
  f.end();
  const want: [string, string][] = [
    ['log', '[job=ingest id=7] INFO [ingest_json]: start'],
    ['warn', '[job=ingest id=7] WARNING [writer]: Rejected record 2: no performers'],
    ['error', '[job=ingest id=7] Traceback (most recent call last):'],
    ['error', '[job=ingest id=7]   File "w.py", line 3'],
    ['error', '[job=ingest id=7] ValueError: bad http://***@h:1'],
    ['log', '[job=ingest id=7] INFO [x]: tail without newline'],
  ];
  check(JSON.stringify(c.lines) === JSON.stringify(want), `lines split across chunks, levelled, tagged, result skipped (${JSON.stringify(c.lines)})`);
}

{
  const c = capture();
  logJobExit('[t]', 0, c.sink); logJobExit('[t]', 3, c.sink); logJobExit('[t]', 2, c.sink); logJobExit('[t]', 1, c.sink); logJobExit('[t]', null, c.sink);
  check(c.lines.map((l) => l[0]).join(',') === 'log,log,warn,error,error', 'exit 0 / busy / partial / failed / killed');
}
{
  const c = capture();
  logJobExit('[t]', 10, c.sink, { 10: 'more remain' });
  check(c.lines[0][0] === 'log' && c.lines[0][1] === '[t] finished: more remain', 'a script-specific OK code is not a failure');
}
check(endedWell(0) && endedWell(10, { 10: 'more remain' }), 'exit 0 and a script-specific OK code: the work is done');
check([1, 2, 3, 10, null].every((code) => !endedWell(code)), 'failed, partial, busy, unknown, killed: worth another try');
check(/^\[job=metadata id=[0-9a-f]{6}\]$/.test(jobTag('metadata')), 'a job without an id gets one');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
