/**
 * What people call a country (lib/countryNames.ts), and that the Python scripts, which read
 * the same ISO file, give each country the same name. No database.
 *   npx tsx tests/country-names.test.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countryCalled, findCountries, resolveCountry } from '../lib/countryNames';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}
const is = (text: string, name: string, code: string, find = resolveCountry) => {
  const found = find(text);
  check(found?.name === name && found.code === code, `${JSON.stringify(text)} is ${name} (${code})${found?.code === code ? '' : `, not ${JSON.stringify(found)}`}`);
};

is('Iceland', 'Iceland', 'is');
is('is', 'Iceland', 'is');
is('KAZ', 'Kazakhstan', 'kz');
is('  Republic   of Armenia ', 'Armenia', 'am');
for (const text of ['TURKEY', 'türkiye', 'Turkiye', 'tr']) is(text, 'Turkey', 'tr');
for (const text of ['Czechia', 'Czech Republic', 'CZE']) is(text, 'Czech Republic', 'cz');
is('Korea, Republic of', 'South Korea', 'kr');
for (const [text, name, code] of [
  ['UK', 'United Kingdom', 'gb'], ['England', 'United Kingdom', 'gb'], ['Scotland', 'United Kingdom', 'gb'], ['great britain', 'United Kingdom', 'gb'],
  ['Holland', 'Netherlands', 'nl'], ['The Netherlands', 'Netherlands', 'nl'], ['Bosnia', 'Bosnia and Herzegovina', 'ba'], ['Macedonia', 'North Macedonia', 'mk'],
  ['Korea', 'South Korea', 'kr'], ['UAE', 'United Arab Emirates', 'ae'], ['USA', 'United States', 'us'], ['Vietnam', 'Vietnam', 'vn'], ['Moldova', 'Moldova', 'md'],
  ['Kosovo', 'Kosovo', 'xk'], ['xk', 'Kosovo', 'xk'],
]) is(text, name, code, countryCalled);
is('Iceland', 'Iceland', 'is', countryCalled);
// The crawl is stored by two writers, which know the same names; and "uk" is no code
for (const text of ['uk', 'England', 'Korea']) check(resolveCountry(text) === null, `${JSON.stringify(text)} only where somebody types`);
is("Cote d'Ivoire", "Côte d'Ivoire", 'ci');
for (const text of ['Narnia', '', '  ', 'xx', 'Unknown']) check(resolveCountry(text) === null, `${JSON.stringify(text)} is no country`);

const python = readFileSync(join(__dirname, '../scripts/database/normalizers/country.py'), 'utf8');
const aliases = [...(/^COUNTRY_NAME_TO_CODE = \{\n([\s\S]*?)^\}/m.exec(python)?.[1] ?? '').matchAll(/^    '([^']+)': '([a-z]{2})',$/gm)];
check(aliases.length > 40, `the scripts' names are found (${aliases.length})`);
const differ = aliases.filter(([, name, code]) => resolveCountry(name)?.name !== name || resolveCountry(name)?.code !== code);
check(differ.length === 0, `they are the names here too${differ.map(([, name]) => `, not ${name}`).join('')}`);

console.log('— what is typed so far —');
const finds = (text: string, first: string[], inOwn?: (code: string) => string | undefined) => {
  const got = findCountries(text, first.length, inOwn).map((c) => (c.as ? `${c.name} (${c.as})` : c.name));
  check(got.join() === first.join(), `${JSON.stringify(text)}: ${first.join(', ')}${got.join() === first.join() ? '' : `, not ${got.join(', ')}`}`);
};
finds('uni', ['United Arab Emirates', 'United Kingdom', 'United States']);
finds('engl', ['United Kingdom (England)']);
finds('hol', ['Netherlands (Holland)']);
finds('is', ['Iceland', 'Isle of Man', 'Israel']);
finds('czechi', ['Czech Republic (Czechia)']);
finds('kos', ['Kosovo']);
finds('turk', ['Turkey', 'Turkmenistan']);
finds('korea', ['South Korea (Korea)', 'North Korea']);
finds('герм', ['Germany (Германия)'], (code) => (code === 'de' ? 'Германия' : undefined));
check(findCountries('', 5).length === 0 && findCountries('narnia', 5).length === 0, 'nothing for nothing, and for what is no country');
const all = findCountries('a', 300);
check(all.every((c) => resolveCountry(c.name)?.code === c.code && resolveCountry(c.code)?.name === c.name), 'whatever the list offers is found again by its name');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
