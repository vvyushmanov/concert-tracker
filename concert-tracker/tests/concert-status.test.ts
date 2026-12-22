/**
 * Unit tests for the Interested / Going status (#35). No database.
 *
 *   npx tsx tests/concert-status.test.ts
 */
import { isConcertStatus, isSaved, nextStatus, peopleByStatus, strongestStatus } from '@/lib/concertStatus';

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
    console.log(`  ✅ ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

console.log('\nnextStatus: one tap');
eq(nextStatus('NONE', 'INTERESTED'), 'INTERESTED', 'star on nothing sets Interested');
eq(nextStatus('NONE', 'GOING'), 'GOING', 'ticket on nothing sets Going');
eq(nextStatus('INTERESTED', 'GOING'), 'GOING', 'ticket moves Interested to Going');
eq(nextStatus('GOING', 'INTERESTED'), 'INTERESTED', 'star moves Going back to Interested');
eq(nextStatus('INTERESTED', 'INTERESTED'), 'NONE', 'star again clears it');
eq(nextStatus('GOING', 'GOING'), 'NONE', 'ticket again clears it');

console.log('\nisConcertStatus, isSaved');
for (const v of ['NONE', 'INTERESTED', 'GOING']) eq(isConcertStatus(v), true, `${v} is a status`);
for (const v of ['going', '', true, null, undefined, 1, ['GOING']]) eq(isConcertStatus(v), false, `${JSON.stringify(v)} is not`);
eq([isSaved('NONE'), isSaved('INTERESTED'), isSaved('GOING')], [false, true, true], 'saved is interested or going');

console.log('\nstrongestStatus, peopleByStatus');
eq(strongestStatus([]), 'NONE', 'nobody: NONE');
eq(strongestStatus(['NONE', 'INTERESTED']), 'INTERESTED', 'interested beats nothing');
eq(strongestStatus(['INTERESTED', 'GOING', 'NONE']), 'GOING', 'going beats interested');
eq(
  peopleByStatus([
    { name: 'You', status: 'INTERESTED' },
    { name: 'mira', status: 'GOING' },
    { name: 'jonas', status: 'NONE' },
    { name: 'ada', status: 'GOING' },
  ]),
  [['Going', ['mira', 'ada']], ['Interested', ['You']]],
  'grouped, going first, people without a mark left out'
);
eq(peopleByStatus([{ name: 'You', status: 'NONE' }]), [], 'no marks: no groups');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
