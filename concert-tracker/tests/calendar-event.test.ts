/** A concert as a calendar entry (#232): Google's link and the file. Unit tests, no database. */
import assert from 'node:assert/strict';
import { calendarEvent, calendarFile, googleCalendarUrl, type CalendarConcert } from '@/lib/calendarEvent';

const at = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 1000;
const act = (name: string, followed = false, isPrimary = false) => ({ isPrimary, artist: { id: name.length, name, followed, playcount: 0 } });
const concert: CalendarConcert = {
  id: 7,
  eventName: 'Big Head - Long Tour',
  eventUrl: 'https://example.com/big-head-7.html',
  dateStart: at(2026, 12, 31),
  dateEnd: at(2026, 12, 31),
  venue: 'Große Halle; Saal 2',
  postalCode: '80639',
  cityMapping: { originalCity: 'München' },
  countryObj: { name: 'Germany', code: 'DE' },
  performers: ['Big Head', 'Small Fry'],
  artists: [act('Big Head', false, true), act('Small Fry', true)],
};
const event = calendarEvent(concert, 'https://app.example');

let passed = 0;
function test(name: string, run: () => void) {
  run();
  passed++;
  console.log(`✅ ${name}`);
}

test('the entry is for the whole day, and ends before the next one', () => {
  assert.deepEqual([event.firstDay, event.endsBefore], ['20261231', '20270101']);
  const without = calendarEvent({ ...concert, dateEnd: null }, '');
  assert.deepEqual([without.firstDay, without.endsBefore], ['20261231', '20270101'], 'no last day: one day');
});

test('a festival covers all of its days, has its own name and says who of it is yours', () => {
  const fest = calendarEvent({ ...concert, eventName: 'Mud Fest', dateEnd: at(2027, 1, 2) }, '');
  assert.deepEqual([fest.firstDay, fest.endsBefore], ['20261231', '20270103']);
  assert.equal(fest.title, 'Mud Fest, München');
  assert.match(fest.details, /^Your artists: Small Fry\n/);
  const strangers = calendarEvent({ ...concert, dateEnd: at(2027, 1, 2), artists: [act('Big Head', false, true), act('Small Fry')] }, '');
  assert.ok(!strangers.details.includes('Your artists'), 'nobody on it is followed');
});

test('it says who, where, and where to read more', () => {
  assert.equal(event.title, 'Small Fry, München', 'the artist the user follows, as in the list');
  assert.equal(event.location, 'Große Halle; Saal 2, 80639 München, Germany');
  for (const line of ['Line-up: Big Head, Small Fry', 'Tickets and start time: https://example.com/big-head-7.html', 'In Concert Tracker: https://app.example/concerts/7'])
    assert.ok(event.details.split('\n').includes(line), line);
});

test('a headliner the title has no room for is named below it', () => {
  const artists = [act('Big Head', true, true), ...['A', 'Bb', 'Ccc'].map((name) => act(name, true))];
  artists.forEach((a, i) => (a.artist.playcount = i));
  const four = calendarEvent({ ...concert, artists }, '');
  assert.equal(four.title, 'Ccc · Bb · A +1, München');
  assert.match(four.details, /^with headliner Big Head · Long Tour\n/);
});

test('a concert the source lists no more says so first', () => {
  const gone = calendarEvent({ ...concert, delistedAt: at(2026, 12, 1) }, '');
  assert.equal(gone.title, 'No longer listed: Small Fry, München');
  assert.match(gone.details, /^It may be cancelled or moved/);
  assert.equal(calendarEvent({ ...concert, delistedAt: null }, '').title, event.title);
});

test('nobody knows the venue: the city is the place', () => {
  assert.equal(calendarEvent({ ...concert, venue: 'TBD', postalCode: null }, '').location, 'München, Germany');
});

test("Google's link has all of it, and stays short with a hundred bands", () => {
  const url = new URL(googleCalendarUrl(event));
  assert.equal(url.origin + url.pathname, 'https://calendar.google.com/calendar/render');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    action: 'TEMPLATE', text: event.title, dates: '20261231/20270101', location: event.location, details: event.details,
  });
  const many = calendarEvent({ ...concert, performers: Array.from({ length: 100 }, (_, i) => `Band ${i} of the Night`) }, '');
  assert.match(many.details, / \+60\n/);
  assert.ok(googleCalendarUrl(many).length < 4000);
});

test('the file is what a calendar expects', () => {
  const file = calendarFile(event, new Date('2026-12-23T10:20:30.456Z'));
  assert.ok(file.startsWith('BEGIN:VCALENDAR\r\n') && file.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(file), 'every line ends with CR LF');
  for (const line of file.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  const lines = file.replaceAll('\r\n ', '').split('\r\n');
  for (const line of [
    'UID:concert-7@concert-tracker',
    'DTSTAMP:20261223T102030Z',
    'DTSTART;VALUE=DATE:20261231',
    'DTEND;VALUE=DATE:20270101',
    'SUMMARY:Small Fry\\, München',
    'LOCATION:Große Halle\\; Saal 2\\, 80639 München\\, Germany',
  ])
    assert.ok(lines.includes(line), line);
  assert.match(lines.find((l) => l.startsWith('DESCRIPTION:'))!, /\\nLine-up: Big Head\\, Small Fry\\n/);
});

test('a name from the source cannot add lines of its own, and a long one is cut between letters', () => {
  const name = `${'İ🤘ß'.repeat(40)}\r\nATTENDEE:x\\`;
  const file = calendarFile({ ...event, title: name }, new Date(0));
  assert.ok(!/^ATTENDEE/m.test(file));
  assert.ok(!file.includes('\ufffd'));
  for (const line of file.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  assert.ok(file.replaceAll('\r\n ', '').includes(`SUMMARY:${'İ🤘ß'.repeat(40)}\\nATTENDEE:x\\\\\r\n`));
});

console.log(`\n${passed} passed`);
