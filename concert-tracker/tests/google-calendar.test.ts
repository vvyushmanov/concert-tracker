/**
 * Integration test for the calendar "Concerts" in Google Calendar (#237): what gets there, what
 * follows it, trouble, switching it off. Google is tests/fake-google.ts; the way there and back is
 * in ui-tests/google-calendar.spec.ts.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/google-calendar.test.ts
 */
import './require-test-db';
import type { ConcertStatus } from '@prisma/client';
import { utcDayStart } from '@/lib/concertDates';
import { mergeDuplicates } from '@/lib/duplicates';
import { APP_KEYS, CALENDAR_SCOPE } from '@/lib/google/api';
import { calendarSwitch, connectCalendar, disconnectCalendar, getCalendarState, lookAgain, offerCalendar } from '@/lib/googleCalendar/account';
import { entryOf, eventFor } from '@/lib/googleCalendar/entries';
import { isBusy, openToken, someCalendarWaits, syncCalendar, syncCalendars } from '@/lib/googleCalendar/sync';
import { linkAccount } from '@/lib/identities';
import { saveMark } from '@/lib/marks';
import { prisma } from '@/lib/prisma';
import { FAKE_GOOGLE, FakeGoogle, type FakeEvent } from './fake-google';

process.env.AUTH_SECRET ??= 'google-calendar-test';
delete process.env.PUBLIC_URL;
const P = '__test_calendar_';
/** Only listings of the source site are ever merged. */
const TWIN = `https://en.concerts-metal.com/concert_-_${P}twin-`;
const now = Math.floor(Date.now() / 1000);
const DAY = 86_400;
const HOUR = 3600;
const HERE = 'https://concerts.example';
const log = console.log;
const said: string[] = [];
console.log = (...line) => (/^\[job=/.test(String(line[0])) ? void said.push(line.join(' ')) : log(...line));
console.warn = console.error = (...line) => void said.push(line.join(' '));

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
const title = (text: string) => log(`\n${text}`);

const google = new FakeGoogle();
let place = { cityMappingId: 0, countryId: 0 };
let users: Record<'ann' | 'bob', number>;

async function cleanup() {
  await prisma.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  await prisma.jobRun.deleteMany({ where: { job: 'calendar' } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // calendars, marks and messages too
  await prisma.concert.deleteMany({ where: { OR: [P, TWIN].map((start) => ({ eventUrl: { startsWith: start } })) } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
}
const saveApp = () => prisma.setting.createMany({ data: APP_KEYS.map((key, i) => ({ key, value: [FAKE_GOOGLE.clientId, FAKE_GOOGLE.clientSecret][i], valueType: 'string', createdAt: now, updatedAt: now })) });

const day = (ahead: number) => utcDayStart(now) + ahead * DAY;
const iso = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
async function concert(name: string, ahead: number, more: object = {}, headliner = name): Promise<number> {
  const stamps = { createdAt: now, updatedAt: now };
  const artist = await prisma.artist.upsert({ where: { name: P + headliner }, update: {}, create: { name: P + headliner, ...stamps } });
  const { id } = await prisma.concert.create({
    data: { eventName: `${P}${name} - Tour`, eventUrl: `${P}${name}`, dateStart: day(ahead), dateEnd: day(ahead), venue: 'Hall', ...place, performers: JSON.stringify([P + headliner]), ticketLinks: '[]', ...stamps, ...more },
  });
  await prisma.artistConcert.create({ data: { artistId: artist.id, concertId: id, isPrimary: true, createdAt: now } });
  return id;
}
const mark = (user: number, concertId: number, status: ConcertStatus) => saveMark(user, concertId, { status });
const events = (account: string): FakeEvent[] => google.of(account).flatMap((c) => [...c.events.values()]).sort((a, b) => a.start.date!.localeCompare(b.start.date!));
const names = (account: string) => events(account).map((e) => e.summary?.replaceAll(P, ''));
const row = (userId: number) => prisma.googleCalendar.findUniqueOrThrow({ where: { userId } });
const messages = async (userId: number) => (await prisma.notification.findMany({ where: { userId, type: 'CALENDAR' }, orderBy: { id: 'asc' } })).map((n) => n.message);
const account = (name: string) => ({ subject: `sub-${name}`, name: `${name}@example.com` });
const connect = (userId: number, name: string, scopes = `openid ${CALENDAR_SCOPE}`) => connectCalendar(userId, account(name), { refresh: google.grant(name), scopes }, HERE, now);
/** What was asked of Google meanwhile. */
async function asking(work: () => Promise<unknown>): Promise<string[]> {
  google.asked = [];
  await work();
  return google.asked.map((line) => line.replace(/cal-[^/]*/, 'CAL').replace(/events\/.*/, 'events/ID'));
}

async function switchingOn() {
  title('switching it on');
  const { ann, bob } = users;
  const [soon, later, over, maybe] = [await concert('Soon', 5), await concert('Later', 40, { dateEnd: day(42), eventName: `${P}Fest` }), await concert('Over', -3), await concert('Maybe', 9)];
  for (const id of [soon, later, over]) await mark(ann, id, 'GOING');
  await mark(ann, maybe, 'INTERESTED');
  const { artistId } = await prisma.artistConcert.findFirstOrThrow({ where: { concertId: soon } });
  await prisma.userArtist.create({ data: { userId: ann, artistId, createdAt: now, updatedAt: now } });
  eq(await getCalendarState(ann), { available: true, account: null, going: 2, calendar: null }, 'before: how many would get there');
  eq(await calendarSwitch(ann), 'off', 'and a concert says it could get there by itself');

  eq(await connect(ann, 'ann', 'openid'), 'unticked', 'without the permission for the calendar nothing is connected');
  eq(await connectCalendar(ann, account('ann'), undefined, HERE, now), 'failed', 'nor without one that lasts');
  await linkAccount(bob, 'google', account('bob'), now);
  eq(await connect(ann, 'bob'), 'taken', 'nor with an account that signs in somebody else');
  eq(await connect(bob, 'ann'), 'other', 'nor with another than the one that signs them in');
  eq([await prisma.googleCalendar.count(), google.calendars.size], [0, 0], 'nothing is left of that');

  eq(await connect(ann, 'ann'), 'connected', 'with it, it is');
  eq((await prisma.identity.findUniqueOrThrow({ where: { userId_provider: { userId: ann, provider: 'google' } } })).subject, 'sub-ann', 'the account signs them in, too');
  eq(google.of('ann').map((c) => c.summary), ['Concerts'], 'there is a calendar of its own');
  eq(names('ann'), [`Soon, City`, `Fest, City`], 'with what they are Going to and is still to come');
  const [first, fest] = events('ann');
  eq([first.start, first.end, first.transparency, first.location?.replace(P, '')], [{ date: iso(day(5)) }, { date: iso(day(6)) }, 'transparent', 'Hall, City, Germany'], 'the whole day, which stays free, and the place');
  eq([first.description?.includes(`${HERE}/concerts/${soon}`), first.source], [true, { title: 'Concert Tracker', url: `${HERE}/concerts/${soon}` }], 'with a link back');
  eq([fest.start.date, fest.end.date], [iso(day(40)), iso(day(43))], 'a festival takes all of its days');
  const state = (await getCalendarState(ann)).calendar!;
  eq([state.entries, state.trouble, state.busy, state.checkedAt! >= now], [2, null, false, true], 'the settings know it');
  eq(await calendarSwitch(ann), 'on', 'and the concerts');
  const { refreshToken } = await row(ann);
  eq([refreshToken.includes('refresh-'), openToken(refreshToken)?.startsWith('refresh-')], [false, true], 'the key is stored encrypted');
  eq(said.some((line) => /refresh-|access-/.test(line)), false, 'and is in no log');
}

async function following() {
  title('it follows');
  const { ann } = users;
  const id = async (name: string) => (await prisma.concert.findFirstOrThrow({ where: { eventUrl: P + name } })).id;
  eq(await asking(() => syncCalendar(ann)), [], 'nothing has changed: Google is not even asked');
  await mark(ann, await id('Maybe'), 'GOING');
  eq(await asking(() => syncCalendar(ann)), ['POST /calendars/CAL/events'], 'one more mark, one request');
  await mark(ann, await id('Maybe'), 'INTERESTED');
  eq(await asking(() => syncCalendar(ann)), ['DELETE /calendars/CAL/events/ID'], 'taken off: it leaves');
  await mark(ann, await id('Maybe'), 'GOING');
  await syncCalendar(ann);
  eq(names('ann'), ['Soon, City', 'Maybe, City', 'Fest, City'], 'and it can come back');

  const mine = events('ann')[0];
  Object.assign(mine, { start: { dateTime: `${iso(day(5))}T20:00:00+01:00`, timeZone: 'Europe/Berlin' }, end: { dateTime: `${iso(day(5))}T23:00:00+01:00`, timeZone: 'Europe/Berlin' }, colorId: '7', reminders: { useDefault: false } });
  const soon = await id('Soon');
  await prisma.concert.update({ where: { id: soon }, data: { venue: 'Bigger Hall' } });
  await syncCalendar(ann);
  let there = google.of('ann')[0].events.get(mine.id)!;
  eq([there.location?.startsWith('Bigger Hall'), there.start.dateTime, there.colorId], [true, `${iso(day(5))}T20:00:00+01:00`, '7'], 'another venue: the time and the color they set there stay');
  await prisma.concert.update({ where: { id: soon }, data: { dateStart: day(12), dateEnd: day(12) } });
  await syncCalendar(ann);
  there = google.of('ann')[0].events.get(mine.id)!;
  eq([there.start, there.end, there.colorId], [{ date: iso(day(12)) }, { date: iso(day(13)) }, '7'], 'another date: the time goes, the color stays');

  await prisma.concert.update({ where: { id: soon }, data: { delistedAt: now } });
  await syncCalendar(ann);
  there = google.of('ann')[0].events.get(mine.id)!;
  eq([there.summary?.replaceAll(P, ''), there.description?.startsWith('It may be cancelled or moved')], ['No longer listed: Soon, City', true], 'a concert that vanished says so');
  await prisma.concert.update({ where: { id: soon }, data: { delistedAt: null } });
  await syncCalendar(ann);
  eq(google.of('ann')[0].events.get(mine.id)!.summary?.replaceAll(P, ''), 'Soon, City', 'and is itself again when it is back');

  google.of('ann')[0].events.delete(mine.id);
  google.of('ann')[0].deleted.add(mine.id);
  await prisma.concert.update({ where: { id: soon }, data: { venue: 'Hall' } });
  eq(await syncCalendar(ann), { changed: 1 }, 'an entry they have deleted there is no trouble');
  eq(names('ann'), ['Maybe, City', 'Fest, City'], 'and stays away');

  // Plays come in every half hour: the title must not depend on them
  eq((await prisma.userArtist.updateMany({ where: { userId: ann }, data: { playcount: 500 } })).count, 1, 'an artist they follow is played');
  eq(await asking(() => syncCalendar(ann)), [], 'other play counts change nothing');

  const maybe = await id('Maybe');
  await prisma.concert.update({ where: { id: maybe }, data: { dateStart: day(-2), dateEnd: day(-2), venue: 'Elsewhere' } });
  eq(await asking(() => syncCalendar(ann)), [], 'what is over stays as it was');
  await mark(ann, maybe, 'NONE');
  await syncCalendar(ann);
  eq(names('ann'), ['Fest, City'], 'unless the mark is taken off');
}

async function merging() {
  title('two listings that were one show');
  const { ann } = users;
  const listing = (name: string, number: number) => {
    const eventUrl = `${TWIN}${number}.html`;
    return concert(name, 20, { eventUrl, sources: { create: { sourceId: `cm:${number}`, eventUrl, leads: true, lastSeenAt: now } } }, 'Twin');
  };
  const [first, second] = [await listing('Twin A', 9200001), await listing('Twin B', 9200002)];
  await mark(ann, first, 'GOING');
  await mark(ann, second, 'GOING');
  await syncCalendar(ann);
  eq(names('ann').filter((n) => n?.startsWith('Twin')).length, 2, 'both are there');
  eq((await mergeDuplicates([[first, second]]))?.outcome, 'DONE', 'merged');
  const left = await prisma.concert.findMany({ where: { id: { in: [first, second] } }, select: { id: true } });
  eq(left.length, 1, 'one concert is left');
  eq(await prisma.calendarEntry.count({ where: { userId: ann, concertId: left[0].id } }), 1, 'with one entry');
  await syncCalendar(ann);
  eq(names('ann').filter((n) => n?.startsWith('Twin')).length, 1, 'and the other one leaves the calendar');
}

async function trouble() {
  title('trouble');
  const { ann, bob } = users;
  const entry = entryOf({ id: 1, eventName: 'X', eventUrl: 'u', dateStart: day(1), dateEnd: day(1), venue: 'V', postalCode: null, cityMapping: { originalCity: 'C' }, countryObj: null, performers: [], artists: [] }, HERE);
  eq(eventFor(entry, entry), null, 'nothing different, nothing to send');

  // The answer was lost, the entry is there
  const lost = await concert('Lost', 15);
  await mark(ann, lost, 'GOING');
  const calendarId = google.of('ann')[0].id;
  await prisma.calendarEntry.create({ data: { userId: ann, eventId: 'abcdef0123', concertId: lost } });
  google.calendars.get(calendarId)!.events.set('abcdef0123', { id: 'abcdef0123', summary: 'old', start: { date: '2026-01-01' }, end: { date: '2026-01-02' } });
  await syncCalendar(ann);
  eq(names('ann').filter((n) => n === 'Lost, City').length, 1, 'an entry whose answer got lost is not there twice');

  google.trouble.set('ann', 'down');
  await mark(ann, lost, 'NONE');
  eq(await syncCalendar(ann), { trouble: 'HTTP 503 (Service unavailable)' }, 'Google is down');
  eq([(await row(ann)).state, await someCalendarWaits(), await someCalendarWaits(now + HOUR + 60), await messages(ann)], ['retry', false, true, []], 'it is tried again in an hour, and nobody is bothered yet');
  await syncCalendar(ann, { check: true, now: now + 3 * DAY });
  await syncCalendar(ann, { check: true, now: now + 4 * DAY });
  eq((await messages(ann)).length, 1, 'after two days they hear of it, once');
  google.trouble.delete('ann');
  eq(await syncCalendar(ann), { changed: 1 }, 'then all is made up for');
  eq([(await row(ann)).state, (await row(ann)).told, await someCalendarWaits()], ['ok', null, false], 'and good again');

  google.trouble.set('ann', 'off');
  const done = await syncCalendars(now);
  eq([done?.outcome, done?.summary], ['PARTIAL', '1 calendar(s) looked at, 0 concert(s) changed there'], 'the API is switched off: the round says it is not all done');
  const [, off] = await messages(ann);
  eq(off?.includes('the Google Calendar API is not switched on'), true, 'and the user what is wrong');
  eq([await asking(() => syncCalendars(now + 5 * HOUR)), await someCalendarWaits(now + 5 * HOUR)], [[], false], 'it is left alone for a while');
  const between = await syncCalendars(now + 5 * HOUR);
  eq([between?.outcome, between?.summary, between?.error?.includes('is not switched on')], ['PARTIAL', '0 calendar(s) looked at, 0 concert(s) changed there, 1 not tried again yet', true], 'and the round does not call that good');
  eq(await someCalendarWaits(now + 6 * HOUR), true, 'then it is time again');
  await prisma.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  eq(await someCalendarWaits(now + 6 * HOUR), false, 'but not without an app at Google: nothing could be done');
  await saveApp();
  google.trouble.set('ann', 'down');
  await syncCalendars(now + 6 * HOUR);
  eq([(await row(ann)).state, (await messages(ann)).length], ['refused', 2], 'one that happens in between is nothing new');
  google.trouble.delete('ann');

  google.calendars.delete(calendarId);
  eq((await syncCalendars(now + 12 * HOUR))?.outcome, 'PARTIAL', 'they have deleted the calendar there: the round finds out');
  eq([(await getCalendarState(ann)).calendar?.trouble, (await messages(ann)).length, await calendarSwitch(ann)], ['gone', 2, 'off'], 'the settings say so, no message does');
  eq(await asking(() => syncCalendars(now + 24 * HOUR)), [], 'and it is left at that');
  google.trouble.set('ann', 'early');
  await lookAgain(ann, now);
  eq([google.of('ann').length, names('ann').length, (await row(ann)).state, (await getCalendarState(ann)).calendar?.entries], [1, 0, 'retry', 0], 'until they want it again. Google does not know the new one everywhere yet: nothing counts as being there');
  google.trouble.delete('ann');
  await syncCalendar(ann);
  eq([google.of('ann').length, names('ann').length > 0, (await row(ann)).state], [1, true, 'ok'], 'the next try puts it all there');

  google.end('ann');
  await syncCalendar(ann, { check: true });
  eq([(await row(ann)).state, (await messages(ann)).at(-1)?.startsWith('Google Calendar is no longer connected')], ['ended', true], 'they have taken the permission back: they are told');
  eq([await syncCalendar(ann, { check: true }), (await messages(ann)).length], [null, 3], 'once');
  const before = google.of('ann')[0].id;
  eq(await connect(ann, 'ann'), 'connected', 'connected again');
  eq(google.of('ann').map((c) => c.id), [before], 'it goes on with the same calendar');

  title('two at once');
  const many = await Promise.all([1, 2, 3].map((n) => concert(`Many ${n}`, 50 + n)));
  for (const id of many) await mark(ann, id, 'GOING');
  const both = [syncCalendar(ann), syncCalendar(ann), syncCalendar(ann)];
  eq(isBusy(ann), true, 'it is known to be at work');
  await Promise.all(both);
  eq([names('ann').filter((n) => n?.startsWith('Many')).length, isBusy(ann)], [3, false], 'nothing gets there twice');
  await connect(bob, 'bob');
  eq([names('bob'), google.of('bob').length], [[], 1], 'somebody else has a calendar of their own');
  google.trouble.set('ann', 'off');
  eq((await syncCalendars(now))?.outcome, 'PARTIAL', 'Google refuses one of the two');
  await mark(bob, many[0], 'GOING');
  eq([(await syncCalendars(now + HOUR))?.summary, names('bob')], ['1 calendar(s) looked at, 1 concert(s) changed there, 1 not tried again yet', ['Many 1, City']], 'the other one goes on as if nothing were');
  await mark(bob, many[0], 'NONE');
  google.trouble.delete('ann');
  await syncCalendars(now + 6 * HOUR);
  eq([names('bob'), (await row(ann)).state, (await row(ann)).nextAt], [[], 'ok', null], 'and both are good again');
}

async function switchingOff() {
  title('switching it off');
  const { ann, bob } = users;
  google.trouble.set('ann', 'down');
  eq(await disconnectCalendar(ann, 'delete'), "Google didn't delete the calendar: HTTP 503 (Service unavailable). Nothing was changed.", 'the calendar could not be deleted');
  eq((await getCalendarState(ann)).calendar !== null, true, 'so it is still on');
  google.trouble.delete('ann');
  const key = openToken((await row(ann)).refreshToken)!;
  eq(await disconnectCalendar(ann, 'delete'), null, 'then it could');
  eq([google.of('ann').length, google.holds(key), await prisma.calendarEntry.count({ where: { userId: ann } })], [0, true, 0], 'calendar and entries are gone. The permission is not given back: it may be one for the Drive too (tests/drive-backup.test.ts)');
  eq((await getCalendarState(ann)).account, 'ann@example.com', 'the account still signs them in');
  eq(await disconnectCalendar(bob, 'keep'), null, 'or without deleting it');
  const [kept] = google.of('bob');
  eq([kept.id === (await row(bob)).calendarId, (await getCalendarState(bob)).calendar, await calendarSwitch(bob)], [true, null, 'off'], 'then it stays there');
  eq([await disconnectCalendar(bob, 'keep'), await syncCalendar(bob)], [null, null], 'off is off');
  await mark(bob, await concert('Bob', 7), 'GOING');
  await connect(bob, 'bob');
  eq([google.of('bob').map((c) => c.id), names('bob')], [[kept.id], ['Bob, City']], 'on again: the same calendar, brought up to date');
  await disconnectCalendar(bob, 'keep');
  google.calendars.delete(kept.id);
  await connect(bob, 'bob');
  eq([google.of('bob').length, names('bob'), (await row(bob)).state], [1, ['Bob, City'], 'ok'], 'and if they have deleted it meanwhile, a new one');
  eq([await disconnectCalendar(bob, 'forget'), await prisma.googleCalendar.count({ where: { userId: bob } }), google.of('bob').length], [null, 0, 1], 'with the account disconnected nothing is kept here, and it stays there');
  eq((await syncCalendars(now))?.summary, 'nobody has one', 'and the round has nothing to do');
  await prisma.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  eq([await calendarSwitch(ann), (await getCalendarState(ann)).available], [null, false], 'a server without an app at Google does not offer it');
}

async function offering() {
  title('offering it once');
  const user = async (name: string) => (await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', createdAt: now, updatedAt: now } })).id;
  const [cat, dan] = [await user('cat'), await user('dan')];
  const [one, two] = [await concert('One', 8), await concert('Two', 9)];
  await mark(cat, await concert('Was', -9), 'GOING');
  eq(await offerCalendar(cat), false, 'not for a concert that is over: the calendar would be empty');
  await mark(cat, one, 'INTERESTED');
  eq(await offerCalendar(cat), false, 'not before they go anywhere');
  await mark(cat, one, 'GOING');
  eq((await Promise.all([offerCalendar(cat), offerCalendar(cat)])).sort(), [false, true], 'at the first concert ahead that they go to, whatever they were at before, and to one of two tabs');
  await mark(cat, one, 'NONE');
  await mark(cat, two, 'GOING');
  eq(await offerCalendar(cat), false, 'never again');
  await mark(dan, one, 'GOING');
  await mark(dan, two, 'GOING');
  eq(await offerCalendar(dan), false, 'who goes to more than one has begun without it');
  await mark(dan, two, 'NONE');
  await connect(dan, 'dan');
  eq(await offerCalendar(dan), false, 'and who has it needs no offer');
  await prisma.user.deleteMany({ where: { id: { in: [cat, dan] } } });
}

async function main() {
  process.env.GOOGLE_ACCOUNTS_URL = await google.listen();
  await cleanup();
  await saveApp();
  const stamps = { createdAt: now, updatedAt: now };
  const { id: countryId } = await prisma.country.findFirstOrThrow({ where: { code: 'de' } });
  const city = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}city`, countryId, ...stamps } });
  const mapping = await prisma.cityMapping.create({ data: { originalCity: `${P}City`, cityNormalizedId: city.id, countryId, source: 'manual', ...stamps } });
  place = { cityMappingId: mapping.id, countryId };
  const user = async (name: string) => (await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', ...stamps } })).id;
  users = { ann: await user('ann'), bob: await user('bob') };
  await switchingOn();
  await following();
  await merging();
  await trouble();
  await offering();
  await switchingOff();
}

main()
  .catch((e) => { failed++; log(e); })
  .finally(async () => {
    await cleanup();
    google.close();
    await prisma.$disconnect();
    log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
