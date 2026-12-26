/** The links of MONITORING_LINKS (lib/monitoringLinks.ts). */
import { monitoringLinks } from '../lib/monitoringLinks';

let failed = 0;
function eq(got: unknown, want: unknown, msg: string) {
  if (JSON.stringify(got) === JSON.stringify(want)) console.log(`  ✅ ${msg}`);
  else { failed++; console.error(`  ❌ ${msg}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); }
}
const a = { name: 'Dashboard', url: 'https://grafana.example/d/one?var-a=b&c=d' };
const b = { name: 'Alerts', url: 'http://localhost:9093/#/alerts' };

delete process.env.MONITORING_LINKS;
eq([monitoringLinks(), monitoringLinks(''), monitoringLinks(' \n')], [[], [], []], 'none');
process.env.MONITORING_LINKS = `${a.name}=${a.url}`;
eq(monitoringLinks(), [a], "the environment's");
eq(monitoringLinks(`\n  ${a.name} = ${a.url}\n${b.name}=${b.url}\n`), [a, b], 'one a line; the address may have a = in it');
eq(monitoringLinks(`${a.name}=${a.url}; ${b.name}=${b.url}`), [a, b], 'or on one line');
eq(monitoringLinks(`x=javascript:alert(1);=https://a.example;https://a.example;y=https://;${b.name}=${b.url}`), [b], 'what is no link is left out');
process.exit(failed ? 1 : 0);
