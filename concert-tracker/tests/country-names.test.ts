/**
 * What people call a country (lib/countryNames.ts), and that the Python scripts, which read
 * the same ISO file, give each country the same name. No database.
 *   npx tsx tests/country-names.test.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

const python = readFileSync(join(__dirname, '../scripts/database/normalizers/country.py'), 'utf8');
const aliases = [...(/^COUNTRY_NAME_TO_CODE = \{\n([\s\S]*?)^\}/m.exec(python)?.[1] ?? '').matchAll(/^    '([^']+)': '([a-z]{2})',$/gm)];
check(aliases.length > 40, `the scripts' names are found (${aliases.length})`);
const differ = aliases.filter(([, name, code]) => resolveCountry(name)?.name !== name || resolveCountry(name)?.code !== code);
check(differ.length === 0, `they are the names here too${differ.map(([, name]) => `, not ${name}`).join('')}`);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
