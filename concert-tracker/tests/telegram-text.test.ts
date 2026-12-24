/** What a message about new concerts says in Telegram (#9), lib/telegramText.ts. Run with: npx tsx tests/telegram-text.test.ts */
import { plainText } from '@/lib/telegram';
import { telegramText, type MessageConcert } from '@/lib/telegramText';

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const today = new Date(2026, 11, 23);
let id = 0;
/** `day`: "2027-01-05". */
const show = (artist: string, city: string, day: string, { favorite = false, playcount = 0 } = {}): MessageConcert => ({
  id: ++id, eventName: `${artist} - Tour`, dateStart: Date.parse(`${day}T00:00:00Z`) / 1000, cityMapping: { originalCity: city },
  artists: [{ isPrimary: true, artist: { id, name: artist, followed: true, favorite, playcount } }] as MessageConcert['artists'],
});
const text = (concerts: MessageConcert[], link: string | null = null) => telegramText(concerts, link, today);

eq(text([show('Vow of Salt', 'Porto', '2027-01-05')], 'https://concerts.example/?concert=7'),
  '🎸 New concert\n\n<b>Vow of Salt</b>: Porto 5 Jan\n\n<a href="https://concerts.example/?concert=7">Open it</a>', 'one concert');
eq(text([show('Hollow Kin', 'Lyon', '2027-02-01', { playcount: 900 }), show('Vow of Salt', 'Porto', '2027-03-05', { favorite: true }), show('Vow of Salt', 'Lisboa', '2027-03-04', { favorite: true })]),
  '🎸 3 new concerts\n\n❤️ <b>Vow of Salt</b>: Lisboa 4 Mar, Porto 5 Mar\n<b>Hollow Kin</b>: Lyon 1 Feb', 'favorites first, a line per artist, its dates in order; no address, no link');
eq(text(['01', '02', '03', '04', '05'].map((d) => show('A', 'X', `2027-05-${d}`))).split('\n')[2], '<b>A</b>: X 1 May, X 2 May, X 3 May, X 4 May, X 5 May', '"and 1 more" would be no shorter');
eq(text(['01', '02', '03', '04', '05', '06'].map((d) => show('A', 'X', `2027-05-${d}`))).split('\n')[2], '<b>A</b>: X 1 May, X 2 May, X 3 May, X 4 May and 2 more', 'many dates: the first four');
eq(text([show('A', 'X', '2027-12-20')]).split('\n')[2], '<b>A</b>: X 20 Dec 2027', 'the year where the day alone would be misread');
eq(text([show('Tom & <Jerry>', 'X', '2027-05-01')]).split('\n')[2], '<b>Tom &amp; &lt;Jerry&gt;</b>: X 1 May', 'names are text, not tags');
const long = Array.from({ length: 80 }, (_, i) => show(`${'<&>'.repeat(60)}${i % 16}`, '&'.repeat(100), '2027-12-20', { playcount: 100 - i }));
eq(plainText(text(long, 'https://concerts.example/?news=123456')).length < 4096, true, 'the longest message is one that Telegram takes');
eq(text([show(`${'x'.repeat(58)}🎸🎸🎸`, `${'y'.repeat(28)}🎸🎸`, '2027-05-01'), show('🎸'.repeat(60), 'X', '2027-05-01')]).split('\n').slice(2),
  [`<b>${'x'.repeat(58)}🎸…</b>: ${'y'.repeat(28)}🎸🎸 1 May`, `<b>${'🎸'.repeat(60)}</b>: X 1 May`], 'a long name is never cut in the middle of a character (#274)');
const crowd = Array.from({ length: 12 }, (_, i) => show(`Artist ${i}`, 'X', '2027-05-01', { playcount: 100 - i }));
eq(text(crowd).split('\n').slice(-2), ['<b>Artist 9</b>: X 1 May', '…and 2 more artists'], 'ten artists, then how many more');
eq(plainText(text([show('Tom & <Jerry>', 'X', '2027-05-01')], 'https://c.example/?a=1&b=2')), '🎸 New concert\n\nTom & <Jerry>: X 1 May\n\nOpen it: https://c.example/?a=1&b=2', 'the same without tags');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
