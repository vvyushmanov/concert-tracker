/**
 * Unit tests for the marks saved since a page was rendered (#109). No database.
 *
 *   npx tsx tests/saved-marks.test.ts
 */
import type { ConcertStatus } from '@/lib/concertStatus';
import { onSaved, rememberSaved, withSavedMarks } from '@/lib/savedMarks';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console[ok ? 'log' : 'error'](`  ${ok ? '✅' : `❌ expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}:`} ${msg}`);
}

const MINUTE = 60_000;
const list = (): { id: number; status: ConcertStatus; notes: string | null; isPrivate: boolean }[] => [
  { id: 1, status: 'NONE', notes: null, isPrivate: false },
  { id: 2, status: 'INTERESTED', notes: 'old', isPrivate: false },
];
const save = (id: number, status: ConcertStatus, now: number, notes: string | null = null) =>
  rememberSaved({ id, status, notes, isPrivate: false, readAt: now }, ['status', 'notes'], now);
const statuses = (l: { status: ConcertStatus }[]) => l.map((c) => c.status);

const first = list();
eq(withSavedMarks(first, 0) === first, true, 'nothing saved: the list itself');

save(1, 'GOING', 10 * MINUTE);
eq(statuses(withSavedMarks(first, 20 * MINUTE)), ['GOING', 'INTERESTED'], 'the same list again (Back) shows the mark saved since');
eq(statuses(first), ['NONE', 'INTERESTED'], 'the list from the server is not changed');

const second = list();
eq(statuses(withSavedMarks(second, 30 * MINUTE)), ['NONE', 'INTERESTED'], 'a list rendered after the save is right as it is');
save(1, 'NONE', 31 * MINUTE);
save(2, 'NONE', 31 * MINUTE, 'new');
eq(withSavedMarks(second, 32 * MINUTE)[1], { id: 2, status: 'NONE', notes: 'new', isPrivate: false }, 'a removed mark and a changed note count too');
eq(statuses(withSavedMarks(first, 33 * MINUTE)), ['NONE', 'NONE'], 'the last save wins');

save(2, 'GOING', 40 * MINUTE);
eq(statuses(withSavedMarks(list(), 40 * MINUTE + 1000)), ['NONE', 'GOING'], 'a page rendered while the save was running gets the mark');

const heard: number[] = [];
const stop = onSaved((s) => heard.push(s.id));
save(7, 'GOING', 50 * MINUTE);
stop();
save(8, 'GOING', 50 * MINUTE);
eq(heard, [7], 'a list on screen hears of each save until it leaves');

// A note save starts, the mark is saved meanwhile, the note's answer (read before the mark) comes last.
const third = list();
withSavedMarks(third, 60 * MINUTE);
save(1, 'GOING', 61 * MINUTE + 500);
rememberSaved({ id: 1, status: 'NONE', notes: 'hotel', isPrivate: false, readAt: 61 * MINUTE }, ['notes'], 61 * MINUTE + 900);
eq(withSavedMarks(third, 62 * MINUTE)[0], { id: 1, status: 'GOING', notes: 'hotel', isPrivate: false }, 'a note saved at the same time keeps the newer mark');
rememberSaved({ id: 1, status: 'NONE', notes: 'hotel', isPrivate: true, readAt: 63 * MINUTE }, ['isPrivate'], 63 * MINUTE + 100);
eq(withSavedMarks(third, 64 * MINUTE)[0].status, 'NONE', 'a later answer is right about everything: the mark was removed elsewhere');

if (failed) process.exit(1);
