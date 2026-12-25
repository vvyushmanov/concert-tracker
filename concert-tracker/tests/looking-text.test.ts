/** What a page says of artists whose concerts are looked for (lib/lookingText.ts, #350). Run: npx tsx tests/looking-text.test.ts */
import { lookingText, onlyOf } from '@/lib/lookingText';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [got, want].map((v) => JSON.stringify(v));
  if (g === w) passed++;
  else failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n     got  ${g}\n     want ${w}`);
};
const some = (count: number, from = 1) => Array.from({ length: count }, (_, i) => ({ id: from + i, name: `Band ${from + i}` }));
const FEBRUARY = Date.UTC(2027, 1, 1) / 1000;

eq(lookingText({ looking: some(1), later: [], until: null }), 'Looking for concerts of Band 1…', 'one');
eq(lookingText({ looking: some(3), later: [], until: null }), 'Looking for concerts of Band 1, Band 2, and Band 3…', 'some by their names');
eq(lookingText({ looking: some(100), later: some(200, 101), until: null }), 'Looking for concerts of 100 of your artists… Concerts of 200 more artists are looked for over the next days.', 'a whole list');
eq(lookingText({ looking: [], later: some(12), until: null }), 'Concerts of 12 of your artists are looked for over the next days.', 'only later');
eq(lookingText({ looking: [], later: some(1), until: FEBRUARY }), 'This month\'s searches are used up: concerts of Band 1 are looked for from February 1 on.', 'when the money is gone');
eq([onlyOf({ looking: some(2), later: some(1, 3), until: null }, 3), onlyOf({ looking: some(2), later: [], until: null }, 3), onlyOf(null), onlyOf({ looking: [], later: [], until: null })],
  [{ looking: [], later: some(1, 3), until: null }, null, null, null], 'of one artist, and nothing where there is nothing to say');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
