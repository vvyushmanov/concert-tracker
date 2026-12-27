/**
 * The trips a user has saved (#217): whose they are, the marks, changes from two devices, deleting and undoing,
 * and what the list says of them.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/saved-trips.test.ts
 */
import './require-test-db';
import { DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { setDepartures, setHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import type { Ticket } from '@/lib/trips/tickets';
import { changePlan, deleteTrip, describeTrip, getTrip, listTrips, MAX_NAME, parseName, parseNotes, parsePlan, restoreTrip, saveTrip, tripsWith, type SavedPlan } from '@/lib/trips/saved';

const P = '__test_saved_trip_';
const now = Math.floor(Date.now() / 1000);
const today = serverToday(now);
const stamps = { createdAt: now, updatedAt: now };
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const made = { users: [] as number[], countries: [] as number[], artists: [] as number[] };

async function run() {
  const user = async (name: string) => {
    const u = await prisma.user.create({ data: { username: P + name, hashedPassword: '', ...stamps } });
    made.users.push(u.id);
    return u.id;
  };
  const [me, other] = [await user('me'), await user('other')];
  const country = await prisma.country.create({ data: { name: `${P}Here`, code: 'x3', ...stamps } });
  made.countries.push(country.id);
  await prisma.userActiveCountry.create({ data: { userId: me, countryId: country.id, createdAt: now } });
  const city = async (name: string, latitude?: number, longitude?: number) => {
    const { id } = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId: country.id, ...stamps } });
    return (await prisma.cityMapping.create({ data: { originalCity: P + name, countryId: country.id, cityNormalizedId: id, latitude, longitude, source: 'manual', ...stamps } })).id;
  };
  const [wien, praha, brno] = [await city('Wien', 48.2082, 16.3738), await city('Praha', 50.0755, 14.4378), await city('Brno')];
  const show = async (name: string, cityMappingId: number, day: number, days = 1) => {
    const a = await prisma.artist.create({ data: { name: P + name, ...stamps } });
    made.artists.push(a.id);
    await prisma.userArtist.create({ data: { userId: me, artistId: a.id, playcount: 50, ...stamps } });
    const dateStart = today + day * DAY;
    return (await prisma.concert.create({ data: {
      eventName: P + name, eventUrl: `https://test.local/${P}${name}`, dateStart, dateEnd: dateStart + (days - 1) * DAY, venue: 'Hall', cityMappingId, countryId: country.id,
      performers: '[]', ticketLinks: '[]', ...stamps, artists: { create: { artistId: a.id, isPrimary: true, createdAt: now } },
    } })).id;
  };
  const [alder, birch, cedar, dogwood] = [await show('Alder', wien, 60), await show('Birch', praha, 62, 2), await show('Cedar', wien, 65), await show('Dogwood', wien, 66)];
  const plan = (out: number, back: number, picks: number[], must = picks.slice(0, 1)): SavedPlan => ({ must, length: null, days: { out: today + out * DAY, back: today + back * DAY }, picks });
  const statusOf = async (concertId: number, userId = me) => (await prisma.userConcert.findUnique({ where: { userId_concertId: { userId, concertId } } }))?.status ?? null;
  const sorted = (p?: SavedPlan) => p && { ...p, picks: [...p.picks].sort((a, b) => a - b) };

  console.log('What a browser sends:');
  eq([parseName('  Wien  '), parseName('   '), parseName(7), parseName('x'.repeat(MAX_NAME)) !== null, parseName('x'.repeat(MAX_NAME + 1)), parseName('🎸'.repeat(MAX_NAME)) !== null], ['Wien', null, null, true, null, true], 'a name: trimmed, not empty, not too long');
  eq([parseNotes(' Hotel '), parseNotes('  '), parseNotes(null), parseNotes(7), parseNotes('ü'.repeat(33_000))], ['Hotel', null, null, undefined, undefined], 'notes: blank ones are none, and too long for the column is said');
  eq(parsePlan('must=3&out=2027-02-06&back=2027-02-14&with=3,4')?.picks, [3, 4], 'a plan is written like its address');
  eq([parsePlan('must=3'), parsePlan(undefined), parsePlan({})], [null, null, null], 'a plan has days');

  console.log('Saving:');
  await prisma.userConcert.createMany({ data: [
    { userId: me, concertId: birch, status: 'GOING', ...stamps },
    { userId: me, concertId: cedar, status: 'NONE', notes: 'balcony', ...stamps },
  ] });
  const saved = await saveTrip(me, 'Two cities', plan(59, 66, [alder, birch, cedar]));
  eq(saved?.marked, 2, 'says how many became Interested');
  eq([await statusOf(alder), await statusOf(birch), await statusOf(cedar)], ['INTERESTED', 'GOING', 'INTERESTED'], 'those without a mark, also one with a note; Going stays');
  eq((await prisma.userConcert.findUniqueOrThrow({ where: { userId_concertId: { userId: me, concertId: cedar } } })).notes, 'balcony', 'and the note is still there');
  const id = saved!.id;
  const got = await getTrip(me, id);
  const all = { visa: true, gone: true, near: true, price: true };
  eq({ ...got, plan: sorted(got?.plan), createdAt: 0 }, { id, name: 'Two cities', notes: null, plan: plan(59, 66, [alder, birch, cedar]), tickets: [], stays: [], version: 1, createdAt: 0, tells: all, turnedDown: [] }, 'it is there with its days, concerts and the must');
  eq(await saveTrip(me, 'Nothing', plan(59, 66, [2 ** 30])), null, 'a trip of concerts nobody knows is none');

  console.log('Nobody else:');
  eq(await getTrip(other, id), null, 'opens it');
  eq(await changePlan(other, id, 1, plan(1, 3, [alder])), 'gone', 'changes the plan');
  eq([await describeTrip(other, id, { name: 'Mine now' }), await deleteTrip(other, id), await restoreTrip(other, id)], [false, false, false], 'renames, deletes or restores it');
  eq([await tripsWith(other, alder), await listTrips(other)], [[], { coming: [], over: [] }] as any, 'or sees it on a concert or in a list');
  eq((await getTrip(me, id))?.name, 'Two cities', 'and it is as it was');

  console.log('Changing:');
  await prisma.userConcert.update({ where: { userId_concertId: { userId: me, concertId: alder } }, data: { status: 'NONE' } });
  const next = plan(59, 67, [alder, birch, dogwood], [birch]);
  eq(await changePlan(me, id, 1, next), 2, 'a change is a new version');
  eq(sorted((await getTrip(me, id))?.plan), sorted(next), 'with the new days, concerts and musts');
  eq([await statusOf(dogwood), await statusOf(alder), await statusOf(cedar)], ['INTERESTED', 'NONE', 'INTERESTED'], 'a new concert becomes Interested; a mark the user took off stays off, and one that left keeps its mark');
  eq(await changePlan(me, id, 1, next), 2, 'the same change again: the browser never got the answer');
  eq(await changePlan(me, id, 1, plan(58, 66, [alder])), 'changed', 'another one made from the old version is refused');
  eq(sorted((await getTrip(me, id))?.plan), sorted(next), 'and writes nothing');
  eq(await changePlan(me, id, 2, plan(59, 67, [])), 3, 'all concerts may go');
  eq(await changePlan(me, id, 3, next), 4, 'and come back');
  eq([await describeTrip(me, id, { name: 'Wien' }), await describeTrip(me, id, { name: 'Wien' }), await describeTrip(me, id, { notes: 'Hotel Post' })], [true, true, true], 'a name, the same again, and notes');
  const flight: Ticket = { by: 'air', legs: [{ start: 'home', end: 1, day: next.days!.out, leaves: '12:10', arrives: '16:40', nights: 0, minutes: 210, changes: 0, from: 'LIS', to: 'VIE', lines: ['TP 1'] }], euros: 90, name: null, link: null };
  await prisma.trip.update({ where: { id }, data: { newSince: 5 } });
  const since = async () => (await prisma.trip.findUniqueOrThrow({ where: { id } })).newSince;
  eq([await changePlan(me, id, 4, next, [flight]), (await getTrip(me, id))?.tickets, await since()], [5, [flight], 5], 'a chosen flight is a change, but what is new for the trip stays new');
  eq([await changePlan(me, id, 4, next, [flight]), await changePlan(me, id, 4, next, []), await changePlan(me, id, 4, next)], [5, 'changed', 5], 'the same again is fine, another choice from an old version is not');
  eq([await changePlan(me, id, 5, next), (await getTrip(me, id))?.tickets], [6, [flight]], 'a page from before there was that keeps it');
  eq([await changePlan(me, id, 6, next, []), (await getTrip(me, id))?.tickets], [7, []], 'and it can be taken away');
  const slept = [{ city: 1, from: 86_400 * 20_000, to: 86_400 * 20_003, price: { amount: 380.5, currency: 'GEL' } }];
  eq([await changePlan(me, id, 7, next, [], slept), await changePlan(me, id, 7, next, [], slept), await changePlan(me, id, 7, next, [], []), await changePlan(me, id, 8, next, []), (await getTrip(me, id))?.stays], [8, 8, 'changed', 9, slept], 'what was paid for housing is a change once, another one from an old version is none, and a page from before there was that keeps it');
  eq([await changePlan(me, id, 9, next, [], []), (await getTrip(me, id))?.stays], [10, []], 'until it is taken away');
  await prisma.trip.update({ where: { id }, data: { version: 4 } });
  const described = await getTrip(me, id);
  eq([described?.name, described?.notes, described?.version], ['Wien', 'Hotel Post', 4], 'are kept, and a plan open elsewhere stays valid');

  console.log('On its concerts:');
  await saveTrip(me, 'Earlier', plan(58, 61, [alder]));
  eq((await tripsWith(me, alder)).map((t) => t.name), ['Earlier', 'Wien'], 'every trip with the concert, the next one first');
  eq((await tripsWith(me, cedar)).length, 0, 'a concert that left has none');

  console.log('The list:');
  const past = (await saveTrip(me, 'Long ago', plan(-20, -12, [alder])))!.id;
  eq((await listTrips(me)).coming.map((t) => [t.name, t.concerts, t.now]), [['Earlier', 1, null], ['Wien', 3, null]], 'without a home city: no costs');
  await setHome(me, { name: 'Lisbon, Portugal', lat: 38.72, lon: -9.14 });
  await setDepartures(me, null);
  const { coming, over } = await listTrips(me);
  eq([coming.map((t) => t.name), over.map((t) => t.id)], [['Earlier', 'Wien'], [past]], 'those to come, the next one first, and those that are over');
  const row = coming[1];
  eq([row.cities, row.concerts, row.busy.length], [[`${P}Wien`, `${P}Praha`, `${P}Wien`], 3, 4], 'the cities in their order, the concerts and their days');
  // Another spelling of the same city: still one city, also while no home is set and in a trip that is over
  const { cityNormalizedId } = await prisma.cityMapping.findUniqueOrThrow({ where: { id: wien } });
  const vienna = await prisma.cityMapping.create({ data: { originalCity: `${P}Vienna`, countryId: country.id, cityNormalizedId, latitude: 48.2082, longitude: 16.3738, source: 'manual', ...stamps } });
  const spelled = (await saveTrip(me, 'Spelled', plan(64, 67, [cedar, dogwood])))!.id;
  const [ended, begun] = [await show('Elder', wien, -20), await show('Fir', vienna.id, -19)];
  const spelledPast = (await saveTrip(me, 'Spelled, over', plan(-21, -18, [ended, begun])))!.id;
  await prisma.concert.update({ where: { id: cedar }, data: { cityMappingId: vienna.id } });
  const both = await listTrips(me);
  eq([...both.coming, ...both.over].filter((t) => [spelled, spelledPast].includes(t.id)).map((t) => t.cities), [[`${P}Vienna`], [`${P}Wien`]], 'two spellings are one city');
  await prisma.concert.update({ where: { id: cedar }, data: { cityMappingId: wien } });
  await prisma.trip.deleteMany({ where: { id: { in: [spelled, spelledPast] } } });
  eq([row.now!.who.length, row.now!.euros > 100, row.now!.news], [3, true, []], 'the bands and what it costs');
  eq([over[0].concerts, over[0].now], [0, null], 'a concert that was put off is not one of a past trip');
  await prisma.concert.update({ where: { id: dogwood }, data: { delistedAt: now } });
  await prisma.concert.update({ where: { id: birch }, data: { dateStart: today + 90 * DAY, dateEnd: today + 91 * DAY } });
  const changed = (await listTrips(me)).coming[1];
  eq([changed.concerts, changed.now!.news.length, changed.now!.news.some((n) => n.startsWith(`${P}Dogwood is no longer listed`)), changed.now!.news.some((n) => n.startsWith(`${P}Birch is on `))], [2, 2, true, true], 'says what has changed since: no longer listed, or on another day');
  eq((await getTrip(me, id))?.plan.picks.includes(birch), true, 'the concert that was put off is still in the trip');
  await prisma.concert.update({ where: { id: dogwood }, data: { cityMappingId: brno } }); // nobody has looked up where that is
  const lost = (await listTrips(me)).coming[1];
  eq([lost.concerts, lost.now!.news.some((n) => n.startsWith(`${P}Dogwood is in ${P}Brno now`))], [1, true], 'or in a city nobody knows the place of yet');

  console.log('Deleting:');
  eq([await deleteTrip(me, id), await getTrip(me, id), (await listTrips(me)).coming.map((t) => t.name), (await tripsWith(me, alder)).map((t) => t.name)], [true, null, ['Earlier'], ['Long ago', 'Earlier']], 'it is gone from every page');
  eq([await changePlan(me, id, 4, next), await describeTrip(me, id, { name: 'x' })], ['gone', false], 'and can’t be changed');
  eq(await statusOf(birch), 'GOING', 'the marks stay');
  eq([await restoreTrip(me, id), await restoreTrip(me, id), (await getTrip(me, id))?.notes], [true, true, 'Hotel Post'], 'undone, also twice: all of it is back');
  await deleteTrip(me, id);
  await prisma.trip.update({ where: { id }, data: { deletedAt: now - 2 * DAY } });
  await deleteTrip(me, past);
  eq([await prisma.trip.count({ where: { id } }), await prisma.tripConcert.count({ where: { tripId: id } }), await prisma.trip.count({ where: { id: past } })], [0, 0, 1], 'after a day it is deleted for good, by the next deletion');
}

run()
  .catch((e) => {
    failed++;
    console.error(e);
  })
  .finally(async () => {
    await prisma.userConcert.deleteMany({ where: { userId: { in: made.users } } });
    await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
    await prisma.user.deleteMany({ where: { id: { in: made.users } } });
    await prisma.artist.deleteMany({ where: { id: { in: made.artists } } });
    await prisma.cityMapping.deleteMany({ where: { countryId: { in: made.countries } } });
    await prisma.cityNormalized.deleteMany({ where: { countryId: { in: made.countries } } });
    await prisma.country.deleteMany({ where: { id: { in: made.countries } } });
    await prisma.$disconnect();
    console.log(failed ? `\n${failed} failed` : '\nAll passed');
    process.exit(failed ? 1 : 0);
  });
