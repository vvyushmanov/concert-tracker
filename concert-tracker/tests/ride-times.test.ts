/**
 * Trains and buses for the rides of a trip (#222): what is read out of an answer, which connection is the
 * best and what is wrong with it (lib/trips/timetable.ts, transitous.ts), and when Transitous is asked
 * (rideTimes.ts). A fake fetch plays it; any other request fails the test.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/ride-times.test.ts
 */
import './require-test-db';
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey, serverToday, utcDayStart } from '@/lib/concertDates';
import { setHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { askRidesNow, CONTACT_KEY, isContact, PER_DAY, rideTimes } from '@/lib/trips/rideTimes';
import { ridesOf, type TripConcert } from '@/lib/trips/rules';
import { bestOf, bestRide, connectionText, lateText, linesText, rideProblem, similarDay, type Connection } from '@/lib/trips/timetable';
import { momentOf, readPlan } from '@/lib/trips/transitous';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

// -- what an answer looks like ------------------------------------------------------
const [VIENNA, PRAGUE] = ['Europe/Vienna', 'Europe/Prague'];
type Leg = [mode: string, name: string, from: string, out: string, to: string, back: string, more?: object];
/** Times are UTC, as theirs. */
const way = (day: string, legs: Leg[]) => ({
  startTime: `${day}T${legs[0][3]}:00Z`, endTime: `${day}T${legs[legs.length - 1][5]}:00Z`,
  legs: legs.map(([mode, displayName, from, out, to, back, more]) => ({
    mode, displayName, tripId: `${displayName} ${out}`, from: { name: from, tz: VIENNA }, to: { name: to, tz: PRAGUE }, startTime: `${day}T${out}:00Z`, endTime: `${day}T${back}:00Z`, ...more,
  })),
});
const read = (day: string, ...ways: Leg[][]) => readPlan({ itineraries: ways.map((w) => way(day, w)) }, parseDayKey(day)!, { from: VIENNA, to: PRAGUE });
const said = (list: Connection[]) => list.map((c) => `${connectionText(c)} | ${linesText(c)}`);
const DAY1 = '2027-01-16';
const U1: Leg = ['SUBWAY', 'U1', 'Stephansplatz', '07:52', 'Wien Hbf', '07:57'];
const RJX: Leg = ['HIGHSPEED_RAIL', 'RJX 254', 'Wien Hbf', '08:10', 'Praha hl.n.', '12:23'];

function reading() {
  console.log('Out of an answer:');
  eq(said(read(DAY1, [['WALK', '', 'START', '07:40', 'Stephansplatz', '07:52'], U1, RJX, ['BUS', '906', 'Praha hl.n.', '12:35', 'Náměstí Míru', '12:40']])),
    ['09:10 – 13:23 · 4.2 h, direct | RJX 254: Wien Hbf → Praha hl.n.'], 'the train itself, at the time it is there: not the underground, the bus and the walk around it');
  eq(said(read(DAY1, [['LONG_DISTANCE', 'EC 204', 'Wien Hbf', '10:25', 'Břeclav', '11:18'], ['TRAM', '1', 'Břeclav', '11:20', 'Břeclav 2', '11:25'], ['LONG_DISTANCE', 'Ex3', 'Břeclav 2', '11:30', 'Praha hl.n.', '14:23']])),
    ['11:25 – 15:23 · 4.0 h, 2 changes | EC 204, 1, Ex3: Wien Hbf → Praha hl.n.'], 'what is in between belongs to it');
  eq(said(read(DAY1, [['REGIONAL_RAIL', 'REX 2504', 'A', '10:00', 'B', '10:30'], ['REGIONAL_RAIL', 'REX 2504', 'B', '10:32', 'C', '11:00']], [['COACH', '', 'A', '12:00', 'B', '12:30', { agencyName: 'FlixBus' }], ['COACH', '', 'B', '12:30', 'C', '12:50', { interlineWithPreviousLeg: true }]])),
    ['11:00 – 12:00 · 1.0 h, direct | REX 2504: A → C', '13:00 – 13:50 · 0.8 h, direct | FlixBus: A → C'], 'no change where one stays in the seat');
  eq(said(read(DAY1, [['BUS', '12', 'Village', '10:00', 'Town', '11:00'], ['BUS', '3', 'Town', '11:05', 'Middle', '11:10']], [['SUBURBAN', 'S 1', 'A', '12:00', 'B', '12:20']])),
    ['11:00 – 12:00 · 1.0 h, direct | 12: Village → Town', '13:00 – 13:20 · 0.3 h, direct | S 1: A → B'], 'a bus of an hour is the way, and so is a suburban train where there is nothing else');
  eq(said(read(DAY1, [['HIGHSPEED_RAIL', 'ICE 5', 'Berlin', '07:00', 'Leipzig', '08:15'], ['SUBURBAN', 'S5X', 'Leipzig', '08:30', 'Zwickau', '09:50'], ['TRAM', '3', 'Zwickau', '09:55', 'Zwickau Markt', '10:05']])),
    ['08:00 – 10:50 · 2.8 h, 1 change | ICE 5, S5X: Berlin → Zwickau'], 'nor is a long suburban train to the city itself left out');
  const other: Leg = ['SUBWAY', 'U3', 'Stephansplatz', '07:30', 'Meidling', '07:40'];
  eq(said(read(DAY1, [other, ['HIGHSPEED_RAIL', 'RJX 254', 'Wien Meidling', '08:03', 'Praha hl.n.', '12:23', { tripId: 'RJX 254 08:10' }]], [U1, RJX])).length, 1, 'one train is one connection, whichever station one gets on at');
  eq(said(read(DAY1, [RJX], [['COACH', 'Slow', 'Wien', '08:00', 'Praha', '13:00']], [['COACH', 'Off', 'Wien', '09:00', 'Praha', '12:00', { cancelled: true }]])),
    ['09:10 – 13:23 · 4.2 h, direct | RJX 254: Wien Hbf → Praha hl.n.'], 'none that leaves sooner and arrives later, and none that is cancelled');
  eq(said(read('2027-01-15', [['NIGHT_RAIL', 'NJ', 'Wien', '23:30', 'Praha', '23:50']])), [], 'one that leaves after midnight there is one of the next day');
  eq(said(readPlan({ itineraries: [{ startTime: '2027-01-16T20:00:00Z', endTime: '2027-01-17T02:10:00Z', legs: [{ mode: 'NIGHT_RAIL', displayName: 'NJ 456', startTime: '2027-01-16T21:10:00Z', endTime: '2027-01-17T02:10:00Z', from: { name: 'Wien' }, to: { name: 'Praha' } }] }] }, parseDayKey(DAY1)!, { from: VIENNA, to: PRAGUE })),
    ['22:10 – 03:10 the next day · 5.0 h, direct | NJ 456: Wien → Praha'], 'a night train, of places without a time zone');
  eq(readPlan({ itineraries: [] }, parseDayKey(DAY1)!, { from: VIENNA, to: PRAGUE }), [], 'nothing found is an answer');
  for (const bad of [null, [], {}, { itineraries: [{}] }, { itineraries: [{ startTime: 'x', endTime: 'y', legs: [{ mode: 'BUS' }] }] }]) {
    let threw = false;
    try { readPlan(bad, parseDayKey(DAY1)!, { from: VIENNA, to: PRAGUE }); } catch { threw = true; }
    eq(threw, true, `${JSON.stringify(bad)} is none`);
  }
  const at = (day: string, hour: number, tz: string) => new Date(momentOf(parseDayKey(day)!, hour, tz)).toISOString().slice(0, 16);
  eq([at('2027-01-16', 7, VIENNA), at('2027-07-16', 7, VIENNA), at('2027-03-28', 5, VIENNA), at('2027-10-31', 5, VIENNA), at('2027-01-16', 7, 'America/New_York')],
    ['2027-01-16T06:00', '2027-07-16T05:00', '2027-03-28T03:00', '2027-10-31T04:00', '2027-01-16T12:00'], 'seven in the morning there, also on the days the clocks change');
}

const conn = (leaves: string, arrives: string, minutes: number, more: Partial<Connection> = {}): Connection =>
  ({ leaves, arrives, nights: 0, minutes, door: minutes + 40, changes: 0, from: 'A', to: 'B', lines: ['X'], ...more });

function choosing() {
  console.log('The best one:');
  const [slow, quick, changes] = [conn('08:00', '13:00', 300), conn('09:00', '13:00', 240), conn('10:00', '13:50', 230, { changes: 1 })];
  eq(bestOf([slow, quick, changes], 'day', true)?.leaves, '09:00', 'the quickest, and a change is worth twenty minutes');
  eq(bestOf([conn('08:00', '08:41', 41, { door: 140 }), conn('08:18', '09:10', 52)], 'early', false)?.leaves, '08:18', 'a bus from the airport is no quicker one');
  eq(bestOf([conn('14:00', '18:10', 250), slow], 'day', true)?.leaves, '08:00', 'one that is there for the concert');
  eq(bestOf([conn('14:00', '18:10', 250), slow], 'day', false)?.leaves, '14:00', 'without a concert that evening any');
  eq(bestOf([conn('21:00', '00:55', 235, { nights: 1 }), conn('19:10', '23:31', 261)], 'evening', false)?.leaves, '19:10', 'in the evening one before midnight');
  eq(bestOf([conn('21:00', '00:55', 235, { nights: 1 }), conn('19:10', '23:31', 390)], 'evening', false, 6)?.leaves, '21:00', 'unless it is over the user’s limit');
  const late = bestOf([conn('16:00', '21:00', 300), conn('15:00', '19:40', 280), conn('16:30', '01:00', 510, { nights: 1 })], 'day', true)!;
  eq([late.leaves, lateText(late, 'day', true)], ['15:00', 'The first one is there at 19:40, too late for the concert'], 'none in time: the first to be there, and it says so');
  eq(lateText(conn('09:00', '11:00', 120), 'early', false), 'The first one is there at 11:00, after work has begun', 'nor before work');
  const evening = [conn('17:16', '18:22', 66), conn('19:16', '20:22', 66)];
  eq([bestOf(evening, 'evening', true)?.leaves, lateText(evening[0], 'evening', true), lateText(evening[1], 'evening', true)], ['17:16', '', 'The first one is there at 20:22, too late for the concert'], 'after work to a concert near home');
  eq(bestOf([], 'day', true), null, 'none at all');

  console.log('A day like it:');
  const like = (day: string, today: string) => { const d = similarDay(parseDayKey(day)!, parseDayKey(today)!); return d && concertDayKey(d); };
  eq([like('2027-06-13', '2027-03-01'), like('2027-06-12', '2027-03-01')], ['2027-04-11', '2027-04-10'], 'the same day of the week, not more than six weeks from now');
  eq([like('2027-03-20', '2026-11-20'), like('2027-03-22', '2026-11-20'), like('2027-03-21', '2026-11-20')], ['2027-01-09', '2027-01-11', '2027-01-10'], 'not around Christmas');
  eq([like('2027-04-10', '2027-03-01'), like('2027-04-13', '2027-03-01'), like('2027-01-02', '2026-11-20')], [null, '2027-04-06', null], 'none for a day that is as near');

  console.log('What is wrong with it:');
  const city = (key: number, name: string, lat: number, lon: number, country: string) => ({ key, name, country, countryName: '', lat, lon });
  const concert = (id: number, day: string, at: ReturnType<typeof city>) => ({ id, who: `Artist ${id}`, day: parseDayKey(day)!, last: parseDayKey(day)!, city: at }) as TripConcert;
  const [wien, praha, bratislava] = [city(1, 'Wien', 48.21, 16.37, 'at'), city(2, 'Praha', 50.08, 14.44, 'cz'), city(3, 'Bratislava', 48.15, 17.11, 'sk')];
  const ride = (rideHours: number, day: string, to = praha) => ridesOf([concert(1, '2027-02-06', wien), concert(2, day, to)], { rideHours })[0];
  eq([ride(4, '2027-02-07').problem, rideProblem(ride(4, '2027-02-07'), conn('08:00', '12:15', 255), { rideHours: 4 })], ['', '4.3 h from Wien to Praha, over your 4 h'], 'longer than the user’s limit, though the estimate was not');
  eq([ride(3, '2027-02-07').problem, rideProblem(ride(3, '2027-02-07'), conn('08:00', '10:50', 170), { rideHours: 3 })], ['~3.8 h from Wien to Praha, over your 3 h', ''], 'and the other way round');
  eq(rideProblem(ride(6, '2027-02-07'), conn('14:00', '19:00', 300), { rideHours: 6 }), 'The first one is there at 19:00, too late for the concert', 'too late');
  const early = ridesOf([concert(1, '2027-02-09', wien), concert(2, '2027-02-10', bratislava)], { rideHours: 6 })[0];
  eq([early.when, rideProblem(early, conn('06:00', '08:20', 140), { rideHours: 6 }), rideProblem(early, conn('05:30', '08:30', 180), { rideHours: 6 })],
    ['early, before work', '', '3 h from Wien to Bratislava on a work day'], 'before work a bit more than two hours will do, not three');
  eq(bestRide(early, [conn('06:00', '08:36', 156, { door: 160 }), conn('06:30', '08:48', 138, { door: 150, changes: 1 })], { rideHours: 6 })?.leaves, '06:30', 'then one of that time is the best, though it has a change');
}

// -- asking -----------------------------------------------------------------------
let asked: { url: URL; agent: string }[] = [];
const trainOn = (on: number) => Response.json({ itineraries: [way(new Date(on * 1000).toISOString().slice(0, 10), [RJX])] });
let reply: (url: URL) => Response = () => trainOn(day);
const good = reply;
const today = serverToday();
const now = today + DAY / 2;
const day = today + 60 * DAY;
globalThis.fetch = (async (input: any, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.origin !== 'https://api.transitous.org') throw new Error(`the test asked ${url}`);
  asked.push({ url, agent: new Headers(init?.headers).get('User-Agent') ?? '' });
  return reply(url);
}) as typeof fetch;

const P = '__test_rides_';
async function asking() {
  console.log('Asking:');
  const stamps = { createdAt: now, updatedAt: now };
  const country = await prisma.country.findFirstOrThrow();
  const city = async (name: string, latitude: number | null, longitude: number | null) =>
    (await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId: country.id, ...stamps, cityMappings: { create: { originalCity: P + name, countryId: country.id, latitude, longitude, source: 'manual', ...stamps } } } })).id;
  const [wien, praha, far, nowhere] = [await city('Wien', 48.2082, 16.3738), await city('Praha', 50.0755, 14.4378), await city('Melbourne', -37.81, 144.96), await city('Nowhere', null, null)];
  const user = (await prisma.user.create({ data: { username: `${P}user`, hashedPassword: '', ...stamps } })).id;
  const known = (more: Partial<Parameters<typeof rideTimes>[1]> = {}, at = now) => { asked = []; return rideTimes(user, { from: wien, to: praha, day, part: 'day', ...more }, at); };
  const ask = async (...args: Parameters<typeof known>) => (await known(...args)).times;
  const contact = (value: string) => prisma.setting.upsert({ where: { key: CONTACT_KEY }, update: { value }, create: { key: CONTACT_KEY, value, valueType: 'string', ...stamps } });

  eq([await ask(), asked.length], [null, 0], 'without a contact nobody is asked');
  await contact('not an address');
  eq([await ask(), asked.length], [null, 0], 'nor with one that is none');
  await contact('https://example.org/concerts');
  const first = await ask();
  eq([(first as Connection[])?.map((c) => c.lines[0]), asked.length], [['RJX 254'], 1], 'with one they are');
  const q = asked[0].url.searchParams;
  eq([asked[0].agent, q.get('fromPlace'), q.get('toPlace'), q.get('searchWindow'), q.get('preTransitModes'), q.get('postTransitModes')], ['ConcertTracker/1.0 (https://example.org/concerts)', '48.21,16.37', '50.08,14.44', '25200', 'BIKE', 'BIKE'], 'by name and contact, and about where the cities are');
  eq([(await ask())?.length, asked.length], [1, 0], 'the next one has the same answer');
  await Promise.all([ask({ part: 'evening' }), rideTimes(user, { from: wien, to: praha, day, part: 'evening' }, now)]);
  eq(asked.length, 1, 'two pages at once ask once');

  eq([await ask({ from: 'home' }), asked.length], [null, 0], 'no home city, no way from there');
  await setHome(user, { name: 'Lisbon, Portugal', lat: 47.071234, lon: 15.439876 });
  await ask({ from: 'home' });
  eq(asked[0]?.url.searchParams.get('fromPlace'), '47.07,15.44', 'from home: about where the city is');
  eq([await ask({ to: far }), await ask({ to: nowhere }), await ask({ to: wien }), await ask({ to: 2 ** 31 - 9 }), await ask({ day: today - DAY }), await ask({ day: today + 400 * DAY }), asked.length], [null, null, null, null, null, null, 0], 'not across half the world, to nowhere, or on a day that is over');

  console.log('An older answer:');
  const age = (seconds: number) => prisma.rideTimes.updateMany({ data: { askedAt: now - seconds } });
  await age(6 * DAY);
  await ask();
  eq(asked.length, 0, 'counts for a week');
  await age(8 * DAY);
  reply = () => new Response('', { status: 500 });
  eq([(await ask())?.length, asked.length], [1, 1], 'then it is asked again, and stays when there is no answer');
  await contact('');
  eq([(await ask())?.length, asked.length], [1, 0], 'also without a contact');
  await contact('https://example.org/concerts');
  await prisma.rideTimes.create({ data: { fromAt: '1,1', toAt: '2,2', day: today - DAY, part: 'day', connections: '[]', askedAt: 0 } });
  reply = () => Response.json({ itineraries: [] });
  eq([await ask(), await ask(), asked.length, await prisma.rideTimes.count({ where: { fromAt: '1,1' } })], [[], [], 0, 0], 'no train at all is an answer, too; those of days that are over go');
  await ask({ day: today + 5 * DAY });
  await age(2 * DAY);
  await ask({ day: today + 5 * DAY });
  eq(asked.length, 1, 'shortly before the day it counts for a day');

  console.log('Too far ahead:');
  await prisma.rideTimes.deleteMany();
  reply = () => Response.json({ error: 'query time is outside of loaded timetable window' }, { status: 400 });
  eq([await ask({ day: today + 200 * DAY }), await ask({ day: today + 201 * DAY }), await ask({ day: today + 202 * DAY }), await ask({ day: today + 203 * DAY })], ['later', 'later', 'later', 'later'], 'the timetables aren’t out, and that is no failure');
  eq([await ask({ day: today + 203 * DAY }), asked.length], ['later', 0], 'which is kept');
  const near = similarDay(today + 203 * DAY, today)!;
  eq(await prisma.rideTimes.count({ where: { day: near } }), 1, 'the same day of the week in a few weeks was asked about, too');
  reply = good;
  await ask({ day: today + 203 * DAY }, now + DAY + 1);
  eq(asked.length, 1, 'for a day');

  console.log('Trains of a similar day:');
  await prisma.rideTimes.deleteMany();
  const dayOf = (url: URL) => utcDayStart(Date.parse(url.searchParams.get('time')!) / 1000);
  const out = (url: URL) => dayOf(url) < today + 90 * DAY;
  reply = (url) => (out(url) ? Response.json({ itineraries: [] }) : Response.json({ error: 'query time is outside of loaded timetable window' }, { status: 400 }));
  eq([await known({ day: today + 210 * DAY }), asked.length], [{ times: 'later', like: null }, 2], 'without any the estimate stays');
  await prisma.rideTimes.deleteMany();
  reply = (url) => (out(url) ? trainOn(dayOf(url)) : Response.json({ error: 'query time is outside of loaded timetable window' }, { status: 400 }));
  const found = await known({ day: today + 210 * DAY });
  eq([(found.times as Connection[]).length, found.like, asked.length], [1, similarDay(today + 210 * DAY, today), 2], 'they are said to be of that day');
  const next = await known({ day: today + 217 * DAY });
  eq([(next.times as Connection[]).length, next.like, asked.length], [1, found.like, 1], 'a week later has the same ones, and only its own day is asked about');
  eq([(await known({ day: today + 210 * DAY })).like, asked.length], [found.like, 0], 'both are kept');
  await prisma.rideTimes.deleteMany();
  reply = good;
  await ask();
  await age(8 * DAY);
  reply = () => Response.json({ error: 'query time is outside of loaded timetable window' }, { status: 400 });
  eq([(await ask())?.length, asked.length, (await ask())?.length, asked.length], [1, 1, 1, 0], 'trains they had before stay');
  await prisma.rideTimes.updateMany({ data: { connections: '[]', askedAt: now - 8 * DAY } });
  eq(await ask(), 'later', 'that they had none isn’t worth keeping');

  console.log('Left alone:');
  await prisma.rideTimes.deleteMany();
  reply = () => new Response('', { status: 502 });
  const parts = ['early', 'day', 'evening'] as const;
  let sent = 0;
  reply = () => Response.json({ error: 'query time is outside of loaded timetable window' }, { status: 400 });
  eq(await ask({ day: today + 10 * DAY }), null, 'a day that must be in them isn’t too far ahead');
  reply = () => Response.json({ error: 'unknown parameter' }, { status: 400 });
  eq([await ask({ day: today + 200 * DAY }), await prisma.rideTimes.count()], [null, 0], 'nor is any other question they refuse');
  await askRidesNow();
  reply = () => new Response('', { status: 502 });
  for (const part of parts) { eq(await ask({ part }), null, 'no answer: nobody knows'); sent += asked.length; }
  reply = good;
  eq([sent, await ask(), asked.length], [3, null, 0], 'after three failures in a row, of three pages, it isn’t asked');
  eq(await prisma.rideTimes.count(), 0, 'and nothing is stored');
  await askRidesNow();
  eq((await ask())?.length, 1, 'another contact: at once');
  reply = () => new Response('', { status: 429, headers: { 'Retry-After': '7200' } });
  await ask({ part: 'early' });
  const pause = await prisma.providerCooldown.findUnique({ where: { provider: 'transitous' } });
  eq(Math.abs((pause?.nextAttemptAt ?? 0) - Date.now() / 1000 - 7200) < 60, true, 'as long as they say');
  await askRidesNow();
  reply = () => new Response('', { status: 403 });
  await ask({ part: 'early' });
  reply = good;
  eq([await ask({ part: 'early' }), asked.length], [null, 0], 'when they say no, too');
  await askRidesNow();
  await prisma.providerUsage.update({ where: { provider_day: { provider: 'transitous', day: utcDayStart(now) } }, data: { requests: PER_DAY - 1 } });
  eq([(await ask({ part: 'early' }))?.length, await ask({ part: 'evening' }), asked.length], [1, null, 0], `no more than ${PER_DAY} a day`);

  eq(['https://github.com/a/b', 'http://example.org', 'me@example.org'].every(isContact), true, 'addresses are');
  eq(['', 'me', 'https://example.org/) x', 'a@b', 'https://example.org\r\nX: 1', 'javascript:alert(1)'].some(isContact), false, 'nothing that breaks the header');
}

async function clean() {
  await prisma.rideTimes.deleteMany();
  await prisma.providerCooldown.deleteMany({ where: { provider: 'transitous' } });
  await prisma.providerUsage.deleteMany({ where: { provider: 'transitous' } });
  await prisma.setting.deleteMany({ where: { key: CONTACT_KEY } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
}

async function main() {
  reading();
  choosing();
  await clean();
  try { await asking(); } finally { await clean(); await prisma.$disconnect(); }
  console.log(failed ? `\n${failed} failed` : '\nAll passed');
  process.exit(failed ? 1 : 0);
}
main();
