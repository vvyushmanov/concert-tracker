/**
 * Unit tests for the Interested / Going status (#35). No database.
 *
 *   npx tsx tests/concert-status.test.ts
 */
import { isConcertStatus, isSaved, nextStatus, onlyMarked, peopleByStatus, strongestStatus } from '@/lib/concertStatus';
import { saveConcertStatus } from '@/lib/saveStatus';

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

eq([isSaved('NONE'), isSaved('INTERESTED'), isSaved('GOING'), isSaved(undefined)], [false, true, true, false], 'isSaved: either mark; a missing status is not one');

console.log('\nonlyMarked: nothing but the mark keeps it on the list');
const bill = (...followed: boolean[]) => followed.map((f) => ({ artist: { followed: f } }));
eq(onlyMarked({ status: 'GOING', artists: bill(false, false) }), true, 'marked, nobody followed');
eq(onlyMarked({ status: 'INTERESTED', artists: [] }), true, 'marked, no artists at all');
eq(onlyMarked({ status: 'GOING', artists: bill(false, true) }), false, 'marked, one followed');
eq(onlyMarked({ status: 'NONE', artists: bill(false) }), false, 'not marked');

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

async function main() {
  console.log('\nsaveConcertStatus: only a mark the server took counts as saved');
  const realFetch = globalThis.fetch;
  const answer = async (httpStatus: number, body: unknown) => {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: httpStatus })) as typeof fetch;
    return saveConcertStatus(1, 'GOING').then(
      (c) => c.status as string,
      () => 'threw'
    );
  };
  eq(await answer(200, { status: 'GOING' }), 'GOING', 'taken');
  eq(await answer(500, {}), 'threw', 'HTTP error');
  eq(await answer(200, { interested: false }), 'threw', 'the previous image answers 200 without the mark');
  globalThis.fetch = realFetch;

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main();
