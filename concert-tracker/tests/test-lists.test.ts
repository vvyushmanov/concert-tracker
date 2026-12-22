/**
 * CI runs `npm run test:unit` and `npm run test:db`, which name every test file
 * (package.json). A file in neither never runs, and nothing says so: it happened to the
 * ingest route's test (#114). Pure:
 *   npx tsx tests/test-lists.test.ts
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const { scripts } = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) as { scripts: Record<string, string> };
const listed = ['test:unit', 'test:db'].flatMap((name) => [...scripts[name].matchAll(/\btsx tests\/(\S+)/g)].map((m) => m[1]));
const files = readdirSync(__dirname, { recursive: true, encoding: 'utf8' }).filter((f) => /\.test\.tsx?$/.test(f));

const unlisted = files.filter((f) => !listed.includes(f));
const twice = listed.filter((f, i) => listed.indexOf(f) !== i);
for (const f of unlisted) console.error(`  ❌ tests/${f} is in no list: add it to test:unit, or to test:db if it needs the database (package.json)`);
for (const f of twice) console.error(`  ❌ tests/${f} is listed twice (package.json)`);
if (!files.length) console.error('  ❌ found no test files');
const failed = unlisted.length + twice.length + (files.length ? 0 : 1);
if (!failed) console.log(`  ✅ CI runs all ${files.length} files of tests/*.test.ts`);
process.exit(failed ? 1 : 0);
