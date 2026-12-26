/** Counting what the server answers (lib/inbound.ts), with a server of our own. No database. */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { countError, inboundStats, kindOf, plainPath, watchResponses } from '../lib/inbound';
import { renderResponseMetrics } from '../lib/metricsText';

let failed = 0;
function eq(got: unknown, want: unknown, msg: string) {
  if (JSON.stringify(got) === JSON.stringify(want)) console.log(`  ✅ ${msg}`);
  else { failed++; console.error(`  ❌ ${msg}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); }
}

async function main() {
  eq(['/', '/concerts', '/api/stats', '/_next/image', '/icon-180x180.png?v=2', '/apiary', '/concerts?q=a.b'].map(kindOf), ['page', 'page', 'api', 'asset', 'asset', 'page', 'page'], 'pages, the API, files');
  eq(plainPath('/api/concerts/123/mark?x=secret'), '/api/concerts/*/mark', 'no ID and no query');
  eq(plainPath(`/invite/${'aBcdEfgh'.repeat(4)}`), '/invite/*', 'no token of an invitation');

  eq(renderResponseMetrics(inboundStats()).includes('code='), false, 'nothing before it watches');
  const said: string[] = [];
  const realError = console.error;
  console.error = (line: string) => void said.push(line);
  const server = http.createServer((request, response) => { response.writeHead(request.url!.includes('bad') ? 500 : request.url!.includes('off') ? 503 : 200).end('x'); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const get = (path: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`).then((r) => r.text());
  watchResponses();
  watchResponses();
  eq(renderResponseMetrics(inboundStats()).match(/^concert_http_responses_total.*$/gm), ['concert_http_responses_total{kind="api",code="500"} 0', 'concert_http_responses_total{kind="page",code="500"} 0'], 'a 500 counts from 0 on');
  for (const path of ['/concerts?artist=7', '/api/bad/42?token=secret', '/api/off', '/api/stats', '/icon-180x180.png']) await get(path);
  await new Promise((resolve) => setTimeout(resolve, 50));
  server.close();

  const context = { routerKind: 'App Router', renderSource: undefined, revalidateReason: undefined } as const;
  const request = { path: '/concerts/42?x=secret', method: 'GET', headers: {} };
  await countError(new TypeError('secret'), request, { ...context, routePath: '/concerts/[id]', routeType: 'render' });
  await countError(new TypeError('secret'), request, { ...context, routePath: '/concerts/[id]/page', routeType: 'render' });
  await countError('secret', { ...request, method: 'POST' }, { ...context, routePath: '/api/stats/route', routeType: 'route' });
  console.error = realError;

  const { responses, errors } = inboundStats();
  eq(Object.fromEntries([...responses].map(([kind, { codes }]) => [kind, codes])), { page: { 200: 1, 500: 0 }, api: { 200: 1, 500: 1, 503: 1 }, asset: { 200: 1 } }, 'each response once');
  eq(errors, [{ route: '/concerts/[id]', type: 'render', count: 2 }, { route: '/api/stats', type: 'route', count: 1 }], 'the errors by route');
  eq(said, [
    '[http] GET /api/bad/* answered 500', '[http] GET /concerts/[id] (render) threw TypeError', '[http] GET /concerts/[id] (render) threw TypeError', '[http] POST /api/stats (route) threw string',
  ], 'a line for each failure, with nothing private; a 503 is none');

  const samples = renderResponseMetrics(inboundStats()).split('\n').filter((l) => l && !l.startsWith('#') && !l.includes('duration'));
  eq(samples, [
    'concert_http_responses_total{kind="api",code="200"} 1', 'concert_http_responses_total{kind="api",code="500"} 1', 'concert_http_responses_total{kind="api",code="503"} 1',
    'concert_http_responses_total{kind="asset",code="200"} 1', 'concert_http_responses_total{kind="page",code="200"} 1', 'concert_http_responses_total{kind="page",code="500"} 0',
    'concert_http_errors_total{route="/concerts/[id]",type="render"} 2', 'concert_http_errors_total{route="/api/stats",type="route"} 1',
  ], 'the metrics');
  process.exit(failed ? 1 : 0);
}
void main();
