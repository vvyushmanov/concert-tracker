/**
 * What a band will probably play, from its latest shows (#17): lib/setlists/setlistfm.ts, expected.ts.
 *   npx tsx tests/setlists.test.ts
 */
import { expected, likely } from '@/lib/setlists/expected';
import { readShow, type Show } from '@/lib/setlists/setlistfm';

let failed = 0;
function eq<T>(actual: T, wanted: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`);
}

const DAY = 86_400;
const today = Date.UTC(2026, 11, 23) / 1000;
const url = 'https://www.setlist.fm/setlist/a-band/2026/a-place-1.html';
const show = (daysAgo: number, ...songs: string[]): Show => ({ at: today - daysAgo * DAY, place: null, url: `${url}?${daysAgo}`, songs });

const raw = {
  eventDate: '05-11-2026', url, venue: { name: 'A Hall', city: { name: 'Tbilisi', country: { code: 'GE', name: 'Georgia' } } },
  sets: { set: [{ song: [{ name: 'Intro', tape: true }, { name: 'One' }, { name: ' Two ', cover: { name: 'Somebody' } }] }, { encore: 1, song: [{ name: 'Three' }, { name: '' }] }] },
};
eq(readShow(raw), { at: Date.UTC(2026, 10, 5) / 1000, place: 'Tbilisi, Georgia', url, songs: ['One', 'Two', 'Three'] }, 'a setlist is read with its encore, without the tape and a song nobody named');
eq(readShow({ ...raw, sets: undefined, set: raw.sets.set })?.songs, ['One', 'Two', 'Three'], 'also as the documentation has it');
eq(readShow({ ...raw, venue: undefined, sets: { set: [] } }), { at: Date.UTC(2026, 10, 5) / 1000, place: null, url, songs: [] }, 'one without a place and songs');
eq([readShow(null), readShow({}), readShow({ ...raw, eventDate: '2026-11-05' }), readShow({ ...raw, url: 'javascript:alert(1)' })], [null, null, null, null], 'what is none is left out');

eq(expected([], today), null, 'nothing is known');
eq(expected([show(1, 'A', 'B', 'C')], today), null, 'three songs are not a show');
eq(expected([show(-3, 'A', 'B', 'C', 'D')], today), null, 'one that is still to come has no songs yet, whatever it says');
const tour = expected([show(9, 'A', 'B', 'C', 'E'), show(2, 'A', 'c', 'B', 'D'), show(5, 'A'), show(20, 'A', 'B', 'E', 'F', 'A'), show(500, 'Old', 'A', 'B', 'C')], today)!;
eq([tour.shows, tour.lastSongs, tour.last.url], [3, 4, `${url}?2`], 'the newest one with songs, and those of the same tour');
eq(tour.songs, [['A', 3], ['c', 2], ['B', 3], ['D', 1], ['E', 2], ['F', 1]], 'in its order, then the others by how often; twice in one night is one show');
eq(expected(Array.from({ length: 15 }, (_, i) => show(i, 'A', 'B', 'C', 'D')), today)!.shows, 10, 'ten shows at most');

eq(likely(tour, 25), ['A', 'c', 'B', 'D', 'E'], "those of the newest show, and what two of five others had");
eq(likely(tour, 3), ['A', 'c', 'B'], 'fewer: the most played, in order');
eq(likely({ shows: 5, lastSongs: 1, songs: [['X', 1], ['Y', 5], ['Z', 4]] }, 2), ['Y', 'Z'], 'a rarity of the newest night goes first');

console.log(failed === 0 ? '\n✅ all passed' : `\n❌ ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
