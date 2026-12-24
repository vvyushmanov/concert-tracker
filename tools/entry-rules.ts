/**
 * Make concert-tracker/lib/trips/entryRules.json anew: the entry rules for each passport that the app
 * comes with (#219). The app itself takes new ones once a day (lib/trips/entryRules.ts), so this is
 * for a change of what is kept, or when the copy has become very old.
 *
 *     cd concert-tracker && npx tsx ../tools/entry-rules.ts
 */
import { writeFileSync } from 'fs';
import { pack, readIndex, readPassport, SOURCE } from '../concert-tracker/lib/trips/wikiRules';

const get = async (path: string) => {
  const response = await fetch(SOURCE + path);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
};

async function main() {
  const index = readIndex(await get('index.json'));
  const passports = index.passports.filter((p) => p.passport !== 'xn').sort((a, b) => a.passport.localeCompare(b.passport)); // of Northern Cyprus: a single line
  const lines: string[] = [];
  for (let i = 0; i < passports.length; i += 20) {
    lines.push(...await Promise.all(passports.slice(i, i + 20).map(async (p) => {
      const { passport, ...article } = p;
      const rules = pack(readPassport(await get(`passports/${passport.toUpperCase()}.json`), p));
      return `    ${JSON.stringify(passport)}: ${JSON.stringify({ ...article, rules })}`; // a line each: a new version is a small diff
    })));
  }
  const head = {
    about: 'Who needs a visa where, by passport. Adapted from Wikipedia’s articles “Visa requirements for … citizens”, by Wikipedia contributors, as read by https://github.com/Riedel-David/Visa-requirements: shortened to a word for each country.',
    license: 'CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/ (this file, not the rest of this repository)',
    readAt: new Date(index.readAt * 1000).toISOString().slice(0, 10),
  };
  writeFileSync('lib/trips/entryRules.json', `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "passports": {\n${lines.join(',\n')}\n  }\n}\n`);
  console.log(`${lines.length} passports`);
}
main();
