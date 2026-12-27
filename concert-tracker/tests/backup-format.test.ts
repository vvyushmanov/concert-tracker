/**
 * What of a file is taken for a user's backup (#326): it may be another one, a newer one, or made up.
 *
 *   npx tsx tests/backup-format.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { NotABackup, readBackup, VERSION, type Backup } from '@/lib/backup/format';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const now = 1_798_000_100;
/** Files of each version. They stay as they are: whoever changes the format has to go on reading them. */
const [first, text] = ['backup-v1.json', 'backup-v2.json'].map((name) => readFileSync(join(__dirname, name), 'utf8'));
const file = (): Backup => JSON.parse(text);
const refused = (v: unknown, at = now): string | null => {
  try {
    readBackup(typeof v === 'string' ? v : JSON.stringify(v), at);
    return null;
  } catch (e) {
    return e instanceof NotABackup ? e.message : `not NotABackup: ${e}`;
  }
};
const changed = (change: (f: any) => void) => {
  const f = file();
  change(f);
  return f;
};

console.log('A backup:');
/** In one order: JSON doesn't care. */
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, w]) => [k, sorted(w)])) : v);
const { unreadable, ...read } = readBackup(text, now);
eq([unreadable, VERSION], [0, 2], 'one of version 2 is read');
/** A file from before a search was a source (#345). */
const listings = (f: Backup) => ({ ...f, concerts: f.concerts.map((c) => ({ ...c, sources: c.sources.map((s) => ({ ...s, artist: null, pages: [] })) })) });
eq(sorted(read), sorted(listings(file())), 'and nothing of it is lost');
const tour = 'https://band.example/tour';
const searched = (more: object) => readBackup(JSON.stringify(changed((f) => f.concerts[0].sources.push({ ...f.concerts[0].sources[0], url: tour, artist: 'Glass Cathedral', pages: [tour, 'https://hall.example/7'], ...more }))), now);
eq(searched({}).concerts[0].sources.map((s) => [s.artist, s.pages]), [[null, []], [null, []], ['Glass Cathedral', [tour, 'https://hall.example/7']]], 'what a search has found says for whom, and on which pages');
eq(searched({ said: { ...file().concerts[0].listing, city_on_pages: 'Derby' } }).concerts[0].sources.map((s) => s.said?.city_on_pages), [undefined, undefined, 'Derby'], 'and where these put it');
eq([searched({ pages: [''] }), searched({ artist: 7 })].map((f) => f.concerts.length + f.concerts.flatMap((c) => c.sources).length), [0, 0], 'no address, no name: such a concert is left out');
const goneAlone = (seenAt: number) => readBackup(JSON.stringify(changed((f) => { f.concerts[0].goneAt = 1_797_950_000; for (const s of f.concerts[0].sources) Object.assign(s, { seenAt, goneAt: null }); })), now).concerts[0].sources.map((s) => s.goneAt);
eq([goneAlone(1_797_900_000), goneAlone(1_797_960_000)], [[1_797_950_000, 1_797_950_000], [null, null]], 'a concert that is gone is so by its listings, but for those that were seen since then');
const older = readBackup(first, now);
const [address, unsaid] = [older.concerts[0].listing.event_url, { said: null, since: null, goneAt: null, artist: null, pages: [] }];
eq([older.unreadable, older.concerts[0].name, older.marks[0].concert, older.trips[0].concerts[0].concert, older.weeks[0].concerts], [0, address, address, address, [address]], 'in one of version 1 a concert goes by its address');
eq(sorted(older.concerts[0].sources), sorted([{ url: address, seenAt: 1_797_900_000, ...unsaid }, { url: address.replace('01.html', '02.html'), seenAt: 1_797_000_000, ...unsaid }]), 'and what each listing says was not in it');

const leg = { start: 'home', end: { city: 'Wien', country: 'at' }, day: 1_801_872_000, leaves: '12:10', arrives: '16:40', nights: 0, minutes: null, changes: null, from: '', to: '', lines: ['TP 1'] };
const ticket = { by: 'air', legs: [leg, { ...leg, start: leg.end, end: 'home' }], euros: 90, name: null, link: null };
const ticketsOf = (tickets: unknown[]) => readBackup(JSON.stringify(changed((f) => { f.trips[0].tickets = tickets; })), now).trips[0]?.tickets;
eq([ticketsOf([ticket]), ticketsOf([{ ...ticket, link: 'javascript:1' }, { ...ticket, legs: [{ ...leg, end: 7 }] }, null])], [[ticket], []] as any, 'what is chosen for a trip goes by the name of its city; one that can’t be read costs nothing else');
const stay = { city: { city: 'Wien', country: 'at' }, from: '2027-02-06', to: '2027-02-11', price: { amount: 380.5, currency: 'GEL' } };
const staysOf = (stays: unknown[]) => readBackup(JSON.stringify(changed((f) => { f.trips[0].stays = stays; })), now).trips[0]?.stays;
eq([staysOf([stay]), staysOf([{ ...stay, to: stay.from }, { ...stay, city: 7 }, { ...stay, price: { amount: 1, currency: 'XAU' } }, null])], [[stay], []] as any, 'so does what was paid for housing');

console.log('What is none:');
eq(['', 'PK\u0003\u0004', '[]', 'null', '7', '{"app":"other"}'].map((t) => refused(t)?.startsWith('This is no backup')), Array(6).fill(true), 'another file');
eq(refused({ ...file(), version: VERSION + 1 })?.includes('newer version of the app'), true, 'one of a newer version, whatever is in it');
eq(refused({ app: 'concert-tracker', version: VERSION + 1 })?.includes('newer version of the app'), true, 'also when it looks quite different');
eq([0, 1.5, '1', null].map((version) => refused({ ...file(), version })?.includes('damaged')), Array(4).fill(true), 'one without a version');
eq(['concerts', 'countries', 'artists', 'marks', 'trips', 'weeks', 'plays', 'settings'].map((key) => refused({ ...file(), [key]: undefined })?.includes('damaged')), Array(8).fill(true), 'one that lacks a part');
eq(refused(file(), now - 10 * 86_400)?.includes('in the future'), true, 'one from the future');
eq(refused({ ...file(), trips: Array(501).fill(file().trips[0]) }), 'The file has more than 500 trips. That is more than this server takes.', 'one with more than anybody has');
eq([[2, 1], [1_700_000_000, 1_700_000_001, 1_700_000_002]].map((at) => refused(changed((f) => { f.plays.at = at; f.plays.track = [0, 0, 9].slice(0, at.length); }))?.includes('damaged')), [true, true], 'one whose plays are out of order, or of no track');

console.log('Entries nobody can read are left out:');
const left = (change: (f: any) => void) => {
  const b = readBackup(JSON.stringify(changed(change)), now);
  return [b.unreadable, b.concerts.length, b.marks.length, b.trips.length, b.weeks.length, b.artists.length];
};
eq(left((f) => { f.concerts[0].listing.date_start = '2027-02-30'; }), [4, 0, 0, 0, 0, 2], 'a concert on no day, and what is about it');
eq(left((f) => { f.marks.push({ ...f.marks[0], status: 'MAYBE' }, { ...f.marks[0], concert: 'https://elsewhere.example/' }, { ...f.marks[0], notes: 'x'.repeat(70_000) }, null, 7); }), [5, 1, 1, 1, 1, 2], 'marks');
eq(left((f) => { f.trips.push({ ...f.trips[0], back: f.trips[0].out }, { ...f.trips[0], back: '2027-09-01' }, { ...f.trips[0], name: ' ' }, { ...f.trips[0], tells: { visa: true } }, { ...f.trips[0], turnedDown: ['https://en.concerts-metal.com/concert_-_Unknown-990000999.html'] }, { ...f.trips[0], visaTold: [{ days: 0, by: '2027-02-01' }] }); }), [6, 1, 1, 1, 1, 2], 'trips without days, too long, without a name');
eq(left((f) => { f.artists.push({ ...f.artists[0], name: '' }, { ...f.artists[0], name: 'x'.repeat(256) }, { ...f.artists[0], mbid: '../../' }, { ...f.artists[0], lastfm: { plays: -1, year: 0, at: 0 } }); }), [4, 1, 1, 1, 1, 2], 'artists');
eq(readBackup(JSON.stringify(changed((f) => { f.marks[0].updatedAt = 2_000_000_000; f.settings.HOME_CITY.changedAt = 2_000_000_000; })), now).marks[0].updatedAt, 1_798_000_000, 'nothing in it was changed after it was made');
eq((readBackup(text.replace('"HOME_CITY"', '"__proto__"'), now).settings as { value?: unknown }).value, undefined, "a setting's key does no harm");
eq(left((f) => { f.concerts.push({ ...f.concerts[0], name: 'other' }, f.concerts[0]); }), [1, 2, 1, 1, 1, 2], 'two concerts of one name');

console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
