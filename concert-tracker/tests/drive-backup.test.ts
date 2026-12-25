/**
 * Integration test for the copy of a user's backup on their Google Drive (#326): when one is made, which stay,
 * trouble, what the user is told, reading one again, switching it off. Google is tests/fake-google.ts; the way
 * there and back is in ui-tests/drive-backup.spec.ts.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/drive-backup.test.ts
 */
import './require-test-db';
import { exportBackup } from '@/lib/backup/export';
import { readBackup } from '@/lib/backup/format';
import { importBackup } from '@/lib/backup/import';
import { alone, Busy } from '@/lib/backup/turn';
import { connectDrive, copyNow, getDriveState, listCopies, NoCopy, readCopy, switchDriveOff } from '@/lib/driveBackup/account';
import { copyBackup, copyBackups, isBusy, openToken, someCopyIsDue } from '@/lib/driveBackup/copy';
import { type Copy, tooMany } from '@/lib/driveBackup/copies';
import { APP_KEYS, CALENDAR_SCOPE, DRIVE_SCOPE } from '@/lib/google/api';
import { disconnectGoogle } from '@/lib/google/disconnect';
import { connectCalendar, disconnectCalendar } from '@/lib/googleCalendar/account';
import { linkAccount } from '@/lib/identities';
import { prisma } from '@/lib/prisma';
import { FAKE_GOOGLE, FakeGoogle } from './fake-google';

process.env.AUTH_SECRET ??= 'drive-backup-test';
delete process.env.PUBLIC_URL;
const P = '__test_drive_';
const now = Math.floor(Date.now() / 1000);
const HOUR = 3600;
const DAY = 24 * HOUR;
const HERE = 'https://concerts.example';
const log = console.log;
const said: string[] = [];
console.log = (...line) => (/^\[(job=|google)/.test(String(line[0])) ? void said.push(line.join(' ')) : log(...line));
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
let users: Record<'ann' | 'bob', number>;

async function cleanup() {
  await prisma.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  await prisma.jobRun.deleteMany({ where: { job: 'drive-backup' } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // copies, settings and messages too
}
const saveApp = () => prisma.setting.createMany({ data: APP_KEYS.map((key, i) => ({ key, value: [FAKE_GOOGLE.clientId, FAKE_GOOGLE.clientSecret][i], valueType: 'string', createdAt: now, updatedAt: now })) });

const row = (userId: number) => prisma.driveBackup.findUniqueOrThrow({ where: { userId } });
const messages = async (userId: number) => (await prisma.notification.findMany({ where: { userId, type: 'BACKUP' }, orderBy: { id: 'asc' } })).map((n) => n.message);
const account = (name: string) => ({ subject: `sub-${name}`, name: `${name}@example.com` });
const BOTH = `openid ${DRIVE_SCOPE}`;
const connect = (userId: number, name: string, scopes = BOTH, origin = HERE) => connectDrive(userId, account(name), { refresh: google.grant(name, scopes), scopes }, origin, now);
/** Something of theirs changes: how they travel. */
const change = (userId: number, value: string) => prisma.userSetting.upsert({
  where: { userId_key: { userId, key: 'HOME_CITY' } }, update: { value }, create: { userId, key: 'HOME_CITY', value, valueType: 'json', createdAt: now, updatedAt: now },
});
const lisbon = (radius: number) => JSON.stringify({ name: 'Lisbon', lat: 38.72 + radius / 1000, lon: -9.14 });
/** The copies there, without the folder: name and what the app sees. */
const copies = (name: string) => google.onDrive(name).filter((f) => f.parent !== null);
const folders = (name: string) => google.onDrive(name).filter((f) => f.parent === null);
/** At this time by everybody's clock. */
const at = (time: number, userId: number) => {
  google.clock = () => time;
  return copyBackup(userId, { now: time });
};
async function asking(work: () => Promise<unknown>): Promise<string[]> {
  google.asked = [];
  await work();
  return google.asked.map((line) => line.replace(/file-\d+/, 'ID'));
}
const why = (work: Promise<unknown>) => work.then(() => null, (e) => (e instanceof NoCopy ? e.message : `not for the user: ${e}`));

function whichStay() {
  title('which copies stay');
  const day = (n: number, hour = 12): Copy => ({ id: `${n}/${hour}`, at: Date.UTC(2026, 11, 31, hour) / 1000 - n * DAY, bytes: 1, md5: 'm', sum: 's', server: HERE, user: '1' });
  const gone = (all: Copy[]) => tooMany(all).map((c) => c.id);
  eq(gone([]), [], 'of none, none goes');
  eq(gone(Array.from({ length: 10 }, (_, n) => day(n))), [], 'one a day for ten days: all');
  eq(gone([day(0, 18), day(0, 9), day(1)]), ['0/9'], 'the last one of a day');
  const year = Array.from({ length: 500 }, (_, n) => day(n));
  const left = year.filter((c) => !tooMany(year).includes(c)).map((c) => new Date(c.at * 1000).toISOString().slice(0, 10));
  eq(left.slice(0, 11), ['2026-12-31', '2026-12-30', '2026-12-29', '2026-12-28', '2026-12-27', '2026-12-26', '2026-12-25', '2026-12-24', '2026-12-23', '2026-12-22', '2026-11-30'], 'the ten last days, then the ends of the months');
  eq([left.length, left.at(-1)], [21, '2026-01-31'], 'twelve months of them');
  eq(gone([day(0), day(100), day(200), day(300)]), [], 'a day counts only if it has a copy: what rarely changes goes back further');
}

async function switchingOn() {
  title('switching it on');
  const { ann, bob } = users;
  await change(ann, lisbon(1));
  eq(await getDriveState(ann), { available: true, account: null, drive: null }, 'before');
  eq(await connect(ann, 'ann', 'openid'), 'unticked', 'without the permission for the Drive nothing is connected');
  eq(await connect(ann, 'ann', `openid ${CALENDAR_SCOPE}`), 'unticked', 'nor with that for the calendar');
  eq(await connectDrive(ann, account('ann'), undefined, HERE, now), 'failed', 'nor without one that lasts');
  await linkAccount(bob, 'google', account('bob'), now);
  eq([await connect(ann, 'bob'), await connect(bob, 'ann')], ['taken', 'other'], 'nor with an account that signs in somebody else, or with another than theirs');
  eq([await prisma.driveBackup.count(), google.files.size], [0, 0], 'nothing is left of that');

  eq(await connect(ann, 'ann'), 'connected', 'with it, it is');
  const [copy] = copies('ann');
  const [folder] = folders('ann');
  eq([copies('ann').length, folder.name, copy.parent === folder.id, /^concert-tracker-\d{4}-\d\d-\d\d\.json$/.test(copy.name)], [1, 'Concert Tracker (concerts.example)', true, true], 'there is a copy, in a folder with the address of the server');
  const read = readBackup(copy.content.toString());
  eq([read.settings.HOME_CITY !== undefined, read.unreadable], [true, 0], 'and it is a backup');
  const state = (await getDriveState(ann)).drive!;
  eq([state.trouble, state.late, state.busy, state.copiedAt! >= now, state.checkedAt! >= now], [null, false, false, true, true], 'the settings know it');
  const { refreshToken } = await row(ann);
  eq([refreshToken.includes('refresh-'), openToken(refreshToken)?.startsWith('refresh-'), copy.content.includes('refresh'), copy.content.includes(refreshToken)], [false, true, false, false], 'the key is stored encrypted, and is not in the copy');
  eq(await messages(ann), [], 'nobody is told what they see');
}

async function everyDay() {
  title('every day');
  const { ann } = users;
  const first = (await row(ann)).nextAt;
  eq([await someCopyIsDue(first - 1), await someCopyIsDue(first), first - now <= DAY], [false, true, true], 'it is due within a day');
  eq(await copyBackup(ann, { now: first - 1 }), null, 'and not before');
  eq(await asking(async () => eq(await at(first, ann), { copied: false }, 'nothing has changed: nothing is copied')), ['GET /files'], 'only looked at');
  eq([(await row(ann)).checkedAt, (await row(ann)).copiedAt! < first, (await row(ann)).nextAt > first + 22 * HOUR], [first, true, true], 'and the settings say so');
  await change(ann, lisbon(2));
  eq(await at(now + 2 * DAY, ann), { copied: true }, 'something has: it is copied');
  eq([copies('ann').length, folders('ann').length], [2, 1], 'into the same folder');
  await change(ann, lisbon(1));
  eq([await at(now + 3 * DAY, ann), copies('ann').length], [{ copied: true }, 3], 'back as it was: that is a change too');
  eq([await at(now + 20 * DAY, ann), await at(now + 34 * DAY, ann)], [{ copied: false }, { copied: true }], 'after a month there is a new one either way: concerts move');

  google.pageSize = 2;
  eq(await at(now + 36 * DAY, ann), { copied: false }, 'a list of several pages is read to its end');
  google.pageSize = 1000;
  for (let day = 40; day < 60; day++) {
    await change(ann, lisbon(day));
    await at(now + day * DAY, ann);
  }
  const days = copies('ann').map((f) => f.createdTime.slice(0, 10)).sort();
  eq(days.slice(-10), Array.from({ length: 10 }, (_, n) => new Date((now + (50 + n) * DAY) * 1000).toISOString().slice(0, 10)), 'the last ten days are there');
  eq([days.length < 15, days[0] < days.at(-10)!], [true, true], 'and of those before only the ends of the months');
}

/** Of the time after everyDay(). */
const T = now + 61 * DAY;

async function theirDrive() {
  title('what they do on their Drive');
  const { ann } = users;
  const newest = () => copies('ann').sort((a, b) => b.createdTime.localeCompare(a.createdTime))[0];
  newest().content = Buffer.from('{}');
  eq(await at(T, ann), { copied: true }, 'they have changed the newest copy: it counts as none, and there is a new one');
  google.files.delete(newest().id);
  eq([await at(T + DAY, ann), newest().createdTime.slice(0, 10)], [{ copied: true }, new Date((T + DAY) * 1000).toISOString().slice(0, 10)], 'they have deleted it: there is a new one');
  const [folder] = folders('ann');
  folder.trashed = true;
  eq(await at(T + 2 * DAY, ann), { copied: true }, 'the folder is in the bin, and all in it');
  eq([copies('ann').length, folders('ann').length, folders('ann')[0].id !== folder.id], [1, 1, true], 'there is another one');
  folder.trashed = false;
  eq([await at(T + 3 * DAY, ann), copies('ann').length > 5], [{ copied: false }, true], 'taken out of the bin, all of them are there again');
}

async function trouble() {
  title('trouble');
  const { ann } = users;
  const start = T + 4 * DAY;
  const count = copies('ann').length;
  await change(ann, lisbon(100));
  google.trouble.set('ann', 'broken');
  eq([await at(start, ann), copies('ann').length], [{ trouble: "the copy didn't arrive whole", ours: 'yes' }, count], 'one that did not arrive whole is taken away again, and no other is');
  eq([(await row(ann)).state, (await row(ann)).nextAt], ['retry', start + HOUR], 'it is tried again in an hour');
  google.trouble.set('ann', 'lost');
  eq([await at(start + HOUR, ann), copies('ann').length], [{ trouble: 'HTTP 503 (Service unavailable)', ours: 'yes' }, count + 1], 'it arrives, but the answer does not');
  google.trouble.delete('ann');
  eq([await at(start + 2 * HOUR, ann), copies('ann').length], [{ copied: false }, count + 1], 'then it is not copied twice');
  eq(await messages(ann), [], 'and nobody was bothered');

  await change(ann, lisbon(101));
  google.trouble.set('ann', 'down');
  await at(start + 30 * HOUR, ann);
  eq((await messages(ann)).length, 0, 'Google is down: not yet a message');
  await at(start + 52 * HOUR, ann);
  await at(start + 60 * HOUR, ann);
  eq([(await messages(ann)).length, (await messages(ann))[0]?.includes('for two days: HTTP 503')], [1, true], 'after two days they hear of it, once');
  google.trouble.set('ann', 'full');
  eq(await at(start + 70 * HOUR, ann), { trouble: 'your Google Drive is full', ours: 'no' }, 'their Drive is full');
  eq([(await messages(ann)).length, (await messages(ann))[1]?.includes('your Google Drive is full'), copies('ann').length], [2, true, count + 1], 'they are told at once, and no old copy is deleted to make room');
  google.trouble.set('ann', 'down');
  await at(start + 80 * HOUR, ann);
  eq([(await row(ann)).state, (await messages(ann)).length], ['refused', 2], 'a timeout in between is nothing new');
  google.trouble.delete('ann');
  eq([await at(start + 90 * HOUR, ann), (await row(ann)).state, (await row(ann)).told, (await row(ann)).problem], [{ copied: true }, 'ok', null, null], 'there is room again, and all is well');

  title('the round');
  const round = start + 5 * DAY;
  eq([(await copyBackups(start + 90 * HOUR))?.summary, (await copyBackups(round))?.summary], ['0 backup(s) looked at, 0 copied', '1 backup(s) looked at, 0 copied'], 'only those whose time has come');
  google.trouble.set('ann', 'off');
  const off = await copyBackups(round + DAY);
  eq([off?.outcome, off?.error?.includes('Google Drive API is not switched on')], ['PARTIAL', true], 'the API is switched off: that is for whoever looks after the server');
  eq((await copyBackups(round + DAY + HOUR))?.outcome, 'PARTIAL', 'also until it is tried again');
  google.trouble.set('ann', 'full');
  await change(ann, lisbon(102));
  eq((await copyBackups(round + 2 * DAY))?.outcome, 'DONE', 'a full Drive is not');
  google.trouble.delete('ann');
  await prisma.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  eq([await someCopyIsDue(round + 3 * DAY), (await copyBackups(round + 3 * DAY))?.error?.includes('no app at Google')], [false, true], 'without an app at Google nothing starts it, and the daily round says why');
  await saveApp();
  eq((await copyBackups(round + 4 * DAY))?.summary, '1 backup(s) looked at, 1 copied', 'with one it goes on');

  title('two at once');
  await change(ann, lisbon(103));
  const before = copies('ann').length;
  google.clock = () => round + 6 * DAY;
  const both = [copyBackup(ann, { now: round + 6 * DAY }), copyBackup(ann, { now: round + 6 * DAY })];
  eq(isBusy(ann), true, 'it is known to be at work');
  eq([await Promise.all(both), copies('ann').length - before <= 1], [[{ copied: true }, null], true], 'nothing gets there twice');
  let free = () => {};
  const reading = alone(() => new Promise<void>((resolve) => { free = resolve; }));
  eq(await alone(async () => 'mine', 150).catch((e) => e instanceof Busy), true, 'one backup at a time is worked on');
  free();
  await reading;
  eq(await alone(async () => 'mine'), 'mine', 'then it is the turn of the next');
}

async function readingAgain() {
  title('a copy is read again');
  const { ann, bob } = users;
  const { copies: list, folder } = await listCopies(ann);
  eq([list.length, folder !== null, list[0].from, list[0].at >= list[1].at], [copies('ann').length - 1, true, null, true], 'they are listed, the newest first, without the one they have changed');
  const { id, md5 } = list[0];
  const text = await readCopy(ann, id, md5);
  eq(text, google.files.get(id)!.content.toString(), 'the text of one of them');
  await prisma.userSetting.deleteMany({ where: { userId: ann, key: 'HOME_CITY' } });
  const outcome = await importBackup(ann, readBackup(text, now + 100 * DAY), { admin: false, dry: false });
  eq([outcome.settings, (await exportBackup(ann)).settings.HOME_CITY !== undefined], [['HOME_CITY'], true], 'brings back what was lost');
  eq(await why(readCopy(ann, id, 'another')), 'This copy is not there any more, or it was changed. Choose another one.', 'not one that has changed since the list');
  eq(await why(readCopy(ann, folder!, md5)), 'This copy is not there any more, or it was changed. Choose another one.', 'nor something else that is there');
  eq(await why(readCopy(bob, id, md5)), 'Google Drive is not connected.', 'nor for somebody else');
  await connect(bob, 'bob');
  eq(await why(readCopy(bob, id, md5)), 'This copy is not there any more, or it was changed. Choose another one.', 'also when they have a Drive of their own');
  google.trouble.set('ann', 'down');
  eq([(await why(listCopies(ann)))?.startsWith("Google Drive didn't answer as it should"), (await row(ann)).state], [true, 'ok'], 'Google is down: it is said, and is no trouble for the daily copy');
  google.trouble.delete('ann');
}

async function anotherServer() {
  title('on, off, and on another server');
  const { ann, bob } = users;
  const there = copies('ann').length;
  await switchDriveOff(ann);
  const off = await row(ann);
  eq([(await getDriveState(ann)).drive, off.state, copies('ann').length], [null, 'off', there], 'off: the copies stay');
  eq([await copyBackup(ann, { asked: true }), await why(listCopies(ann))], [null, 'Google Drive is not connected.'], 'off is off');
  google.clock = () => now + 200 * DAY;
  await change(ann, lisbon(200));
  google.trouble.set('ann', 'down');
  await connect(ann, 'ann', BOTH, 'https://other.example');
  eq([(await row(ann)).state, (await getDriveState(ann)).drive?.found], ['retry', false], 'on again, and Google does not answer at first');
  google.trouble.delete('ann');
  eq([await copyBackup(ann, { now: now + 2 * HOUR }), (await getDriveState(ann)).drive?.found, copies('ann').length], [{ waits: there - 1 }, true, there], 'at the next look the copies are found, and there is no new one yet');
  await connect(ann, 'ann', BOTH, 'https://other.example');
  eq([(await getDriveState(ann)).drive?.found, copies('ann').length], [true, there], 'at once, if Google answers');
  const again = await row(ann);
  eq([again.origin, again.copiedAt !== null, again.checkedAt, again.nextAt - now > 23 * HOUR], [HERE, true, null, true], 'it is the same server, also by another address. The next copy comes tomorrow');
  await copyNow(ann);
  eq([(await row(ann)).state, (await getDriveState(ann)).drive?.found, copies('ann').some((f) => f.content.includes('38.92'))], ['ok', false, true], 'or when they want one');

  // The same person on another server
  await prisma.identity.deleteMany({ where: { userId: bob } });
  await prisma.driveBackup.deleteMany({ where: { userId: bob } });
  const mine = (await listCopies(ann)).copies.map((c) => c.id);
  await prisma.identity.deleteMany({ where: { userId: ann } });
  await connect(bob, 'ann', BOTH, 'https://other.example');
  eq((await getDriveState(bob)).drive?.found, true, 'a new server finds the copies of the old one');
  const { copies: seen, folder } = await listCopies(bob);
  eq([seen.length, seen.every((c) => c.from === 'concerts.example'), folder], [mine.length, true, null], 'and says whose they are');
  for (let day = 0; day < 13; day++) {
    await change(bob, lisbon(day));
    await at(now + (300 + day) * DAY, bob);
  }
  eq([mine.every((id) => google.files.has(id)), folders('ann').map((f) => f.name).sort()], [true, ['Concert Tracker (concerts.example)', 'Concert Tracker (concerts.example)', 'Concert Tracker (other.example)']], 'its own copies push out none of them, and have a folder of their own');

  // Another profile of the same person on the same server
  await prisma.driveBackup.deleteMany({ where: { userId: { in: [ann, bob] } } });
  await connect(bob, 'ann');
  eq((await listCopies(bob)).copies.filter((c) => c.from === 'another profile here').length, mine.length, 'another profile here sees them, too');
  for (let day = 0; day < 13; day++) {
    await change(bob, lisbon(day));
    await at(now + (400 + day) * DAY, bob);
  }
  eq([mine.every((id) => google.files.has(id)), (await listCopies(bob)).copies.filter((c) => c.from === null).length <= 11], [true, true], 'and deletes none of them, only its own');
}

async function theEnd() {
  title('the permission is over');
  const { ann, bob } = users;
  await prisma.driveBackup.deleteMany({});
  await prisma.identity.deleteMany({ where: { userId: { in: [ann, bob] } } });
  await prisma.notification.deleteMany({ where: { userId: ann } });
  google.files.clear();
  google.clock = () => now;
  await connect(ann, 'ann');
  google.end('ann');
  eq(await copyBackup(ann, { asked: true, now }), { trouble: 'HTTP 400 (invalid_grant)', ours: 'no' }, 'they have taken it back');
  eq([(await row(ann)).state, await messages(ann)], ['ended', []], 'whoever is in the settings sees it there');
  await connect(ann, 'ann');
  google.end('ann');
  eq((await copyBackups(now + 2 * DAY))?.outcome, 'DONE', 'the round finds out, and has done its work');
  eq([(await row(ann)).state, (await messages(ann))[0]?.startsWith('Google Drive is no longer connected')], ['ended', true], 'they are told');
  eq([await copyBackup(ann, { now: now + 4 * DAY }), (await messages(ann)).length, await someCopyIsDue(now + 4 * DAY)], [null, 1, false], 'once');
  eq(await why(listCopies(ann)), 'Google Drive is not connected.', 'and there is nothing to choose');

  title('the first copy breaks off');
  await prisma.driveBackup.deleteMany({ where: { userId: ann } });
  google.files.clear();
  await connect(ann, 'ann');
  google.files.clear();
  // The process ends between Google's first answer and the copy, as in a rollout
  await prisma.driveBackup.update({ where: { userId: ann }, data: { foundBefore: null, copiedAt: null, checkedAt: null, nextAt: now } });
  const stopped = new AbortController();
  let free = () => {};
  const other = alone(() => new Promise<void>((resolve) => { free = resolve; })); // it waits here for its turn
  const first = copyBackup(ann, { now, signal: stopped.signal }).then(() => 'done', () => 'stopped');
  for (let i = 0; i < 500 && (await row(ann)).foundBefore === null; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  stopped.abort();
  eq([await first, (await row(ann)).foundBefore], ['stopped', false], 'Google has answered that there are none, and then it is stopped');
  free();
  await other;
  eq([(await row(ann)).state, (await row(ann)).checkedAt, (await getDriveState(ann)).drive?.found], ['ok', null, false], 'nobody is told of copies from before');
  eq([await copyBackup(ann, { now: now + 2 * HOUR }), copies('ann').length], [{ copied: true }, 1], 'and the next look makes it');

  title('the copies alone, and Google disconnected');
  const key = openToken((await row(ann)).refreshToken)!;
  await switchDriveOff(ann);
  eq(google.holds(key), true, 'switched off, the permission stays');
  await disconnectGoogle(ann);
  eq(google.holds(key), false, 'then it is given back');

  title('with the calendar');
  const [calendar, drive] = [google.grant('ann'), google.grant('ann', BOTH)];
  await connectCalendar(ann, account('ann'), { refresh: calendar, scopes: `openid ${CALENDAR_SCOPE}` }, HERE, now);
  await connectDrive(ann, account('ann'), { refresh: drive, scopes: BOTH }, HERE, now);
  eq(await disconnectCalendar(ann, 'delete'), null, 'the calendar is switched off and deleted');
  eq([google.holds(drive), await copyBackup(ann, { asked: true, now })], [true, { copied: false }], 'the copies go on: Google was not told to take everything back');
  await switchDriveOff(ann);
  eq(google.holds(drive), true, 'nor when the copies are switched off');
  await disconnectGoogle(ann);
  eq([google.holds(drive), google.holds(calendar), await prisma.driveBackup.count({ where: { userId: ann } }), copies('ann').length], [false, false, 0, 1], 'Google disconnected: then it is, nothing is kept here, and the copies stay there');
  for (const how of ['keep', 'delete'] as const) {
    const only = google.grant('ann');
    await connectCalendar(ann, account('ann'), { refresh: only, scopes: `openid ${CALENDAR_SCOPE}` }, HERE, now);
    await disconnectCalendar(ann, how);
    eq(google.holds(only), true, `a calendar alone, switched off (${how})`);
    await disconnectGoogle(ann);
    eq([google.holds(only), await prisma.googleCalendar.count({ where: { userId: ann } })], [false, 0], 'and then Google disconnected: the permission is given back');
  }
}

async function theLogs() {
  title('the logs');
  eq(said.filter((line) => /refresh-|access-|upload_id|fake-google-secret|38\.\d/.test(line)), [], 'no key, no address of an upload, nothing of theirs');
}

async function main() {
  process.env.GOOGLE_ACCOUNTS_URL = await google.listen();
  await cleanup();
  await saveApp();
  const user = async (name: string) => (await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', createdAt: now, updatedAt: now } })).id;
  users = { ann: await user('ann'), bob: await user('bob') };
  whichStay();
  await switchingOn();
  await everyDay();
  await theirDrive();
  await trouble();
  await readingAgain();
  await anotherServer();
  await theEnd();
  await theLogs();
}

main()
  .catch((e) => { failed++; log(e); })
  .finally(async () => {
    await cleanup();
    google.close();
    await prisma.$disconnect();
    if (failed > 0) log(said.join('\n'));
    log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
