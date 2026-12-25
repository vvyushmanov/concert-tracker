/**
 * What people call a country (lib/countryNames.ts). No database.
 *   npx tsx tests/country-names.test.ts
 */
import { resolveCountry } from '../lib/countryNames';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}
const is = (text: string, name: string, code: string) => {
  const found = resolveCountry(text);
  check(found?.name === name && found.code === code, `${JSON.stringify(text)} is ${name} (${code})${found?.code === code ? '' : `, not ${JSON.stringify(found)}`}`);
};

is('Iceland', 'Iceland', 'is');
is('is', 'Iceland', 'is');
is('KAZ', 'Kazakhstan', 'kz');
is('  Republic   of Armenia ', 'Armenia', 'am');
for (const text of ['TURKEY', 'türkiye', 'Turkiye', 'tr']) is(text, 'Turkey', 'tr');
for (const text of ['Czechia', 'Czech Republic', 'CZE']) is(text, 'Czech Republic', 'cz');
is('Korea, Republic of', 'South Korea', 'kr');
is("Cote d'Ivoire", "Côte d'Ivoire", 'ci');
for (const text of ['Narnia', '', '  ', 'xx', 'Unknown']) check(resolveCountry(text) === null, `${JSON.stringify(text)} is no country`);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
