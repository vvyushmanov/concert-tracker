/** Counting what is asked of others (lib/outbound.ts), with real requests to a server of our own. No database. */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { outboundStats, serviceOf, watchRequests } from '../lib/outbound';
import { SECONDS } from '../lib/requestStats';
import { renderLimitMetrics, renderRequestMetrics } from '../lib/metricsText';
import { whyPaused } from '../lib/providers/pauses';

let failed = 0;
let passed = 0;
function eq(got: unknown, want: unknown, msg: string) {
  if (JSON.stringify(got) === JSON.stringify(want)) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); }
}

async function main() {
  eq([
    serviceOf('https://ignav.com', '/api/fares/search'), serviceOf('https://api.telegram.org', '/bot1:secret/getMe'),
    serviceOf('https://api.spotify.com', '/v1/me'), serviceOf('https://accounts.spotify.com', '/api/token'), serviceOf('https://api.spotify.com', '/v1/artists?ids=1,2'),
    serviceOf('https://ia801.us.archive.org', '/x'), serviceOf('https://www.googleapis.com', '/drive'),
  ], ['ignav', 'telegram', 'spotify', 'spotify', 'spotify-photos', 'coverartarchive', 'google'], 'the services by their hosts, Spotify\'s photos apart');
  eq([serviceOf('https://api.new.example', '/a?key=1'), serviceOf('https://notignav.com', '/')], ['api.new.example', 'notignav.com'], 'one nobody has named: its host, nothing else of the address');

  const server = http.createServer((request, response) => {
    if (request.url === '/never') return;
    if (request.url === '/ok') response.writeEarlyHints({ link: '</a>; rel=preload' });
    if (request.url === '/moved') return void response.writeHead(302, { location: '/ok' }).end();
    response.writeHead(request.url === '/ok' ? 200 : Number(request.url!.slice(1))).end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, init?: RequestInit) => fetch(at + path, init).then((r) => r.text(), () => null);

  await get('/ok');
  eq(outboundStats().size, 0, 'nothing is counted before');
  watchRequests();
  watchRequests();
  await Promise.all([get('/ok'), get('/ok'), get('/402'), get('/429'), get('/503'), get('/moved'), get('/never', { signal: AbortSignal.timeout(300) })]);
  const stop = new AbortController();
  const stopped = get('/never', { signal: stop.signal });
  setTimeout(() => stop.abort(), 50);
  await stopped;
  await new Promise((r) => setTimeout(r, 50));

  const own = outboundStats().get('127.0.0.1')!;
  eq(Object.entries(own.codes).sort(), [['200', 3], ['302', 1], ['402', 1], ['429', 1], ['503', 1], ['aborted', 1], ['timeout', 1]], 'every request once, with what became of it; a redirect is one more');
  eq(own.took.reduce((a, b) => a + b), 9, 'each of them has its time');
  eq([own.took.length, own.seconds >= 0.3], [SECONDS.length + 1, true], 'the one that timed out counts with what we waited');
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fetch(at.replace('127.0.0.1', 'localhost')).catch(() => null);
  await new Promise((r) => setTimeout(r, 50));
  eq(outboundStats().get('localhost')?.codes, { error: 1 }, 'no connection');

  const lines = renderRequestMetrics(new Map([['ignav', { codes: { '200': 2, '402': 1 }, took: [1, 0, 1, 0, 0, 0, 0, 0, 1], seconds: 71.25 }]])).split('\n');
  const samples = lines.filter((l) => l && !l.startsWith('#'));
  const bucket = (le: string | number, n: number) => `concert_api_request_duration_seconds_bucket{api="ignav",le="${le}"} ${n}`;
  eq(samples, [
    'concert_api_requests_total{api="ignav",code="200"} 2', 'concert_api_requests_total{api="ignav",code="402"} 1',
    ...SECONDS.map((le, i) => bucket(le, i < 2 ? 1 : 2)), bucket('+Inf', 3),
    'concert_api_request_duration_seconds_sum{api="ignav"} 71.250', 'concert_api_request_duration_seconds_count{api="ignav"} 3',
  ], 'as Prometheus wants it: the buckets add up');
  eq(lines.filter((l) => l.startsWith('# TYPE')), ['# TYPE concert_api_requests_total counter', '# TYPE concert_api_request_duration_seconds histogram'], 'with their types');

  eq([
    'refused: HTTP 402 (billing_required)', 'HTTP 429 (monthly_spend_limit_reached)', '1 failure(s) in a row, last: HTTP 429 (rate limited)', '1 failure(s) in a row, last: its quota is used up',
    'refused: HTTP 401', 'refused: HTTP 403 (forbidden)', '3 failure(s) in a row, last: HTTP 503 (server error)', '3 failure(s) in a row, last: HTTP 403',
  ].map(whyPaused), ['limit', 'limit', 'limit', 'limit', 'key', 'key', 'failures', 'failures'], 'why one is paused');
  const limits = renderLimitMetrics({
    paused: [{ service: 'ignav', why: 'limit', until: 1600 }, { service: 'fanart', why: 'failures', until: 990 }],
    quotas: [{ service: 'ignav', quota: 'free', used: 41, limit: 1000 }],
  }, 1000).split('\n').filter((l) => l && !l.startsWith('#'));
  eq(limits, [
    'concert_api_paused_seconds{api="ignav",why="limit"} 600', 'concert_api_paused_seconds{api="fanart",why="failures"} 0',
    'concert_api_quota_used{api="ignav",quota="free"} 41', 'concert_api_quota_limit{api="ignav",quota="free"} 1000',
  ], 'the pauses and the limits');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
void main();
