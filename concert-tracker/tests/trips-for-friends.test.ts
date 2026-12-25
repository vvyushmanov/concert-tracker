/**
 * A trip that friends see (#221): who sees it, that nothing else of it gets out, joining, who is in, and what is
 * left when it isn't shown any more or the friendship is over.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/trips-for-friends.test.ts
 */
import './require-test-db';
import { DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { setHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { friendTrips, getSharing, joinTrip, showTrip } from '@/lib/trips/friends';
import { changePlan, deleteTrip, describeTrip, getTrip, restoreTrip, saveTrip, type SavedPlan } from '@/lib/trips/saved';

const P = '__test_friends_trip_';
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
  const [ann, ben, cem, eve] = [await user('ann'), await user('ben'), await user('cem'), await user('eve')];
  const friends = (userId: number, friendId: number, status: 'ACCEPTED' | 'PENDING' = 'ACCEPTED') => prisma.friendship.create({ data: { userId, friendId, status, ...stamps } });
  // Asked by the one and by the other. Eve has only asked
  await friends(ann, ben);
  await friends(cem, ann);
  await friends(eve, ann, 'PENDING');
  const country = await prisma.country.create({ data: { name: `${P}Here`, code: 'x4', ...stamps } });
  made.countries.push(country.id);
  const city = async (name: string, latitude?: number, longitude?: number) => {
    const { id } = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId: country.id, ...stamps } });
    return (await prisma.cityMapping.create({ data: { originalCity: P + name, countryId: country.id, cityNormalizedId: id, latitude, longitude, source: 'manual', ...stamps } })).id;
  };
  const [wien, praha, brno] = [await city('Wien', 48.2082, 16.3738), await city('Praha', 50.0755, 14.4378), await city('Brno')];
  const artists = new Map<string, number>();
  const artist = async (name: string) => {
    if (!artists.has(name)) artists.set(name, (await prisma.artist.create({ data: { name: P + name, ...stamps } })).id);
    made.artists.push(artists.get(name)!);
    return artists.get(name)!;
  };
  const show = async (names: string[], cityMappingId: number, day: number) => {
    const ids = await Promise.all(names.map(artist));
    const dateStart = today + day * DAY;
    return (await prisma.concert.create({ data: {
      eventName: P + names[0], eventUrl: `https://test.local/${P}${names[0]}`, dateStart, dateEnd: dateStart, venue: 'Hall', cityMappingId, countryId: country.id,
      performers: '[]', ticketLinks: '[]', ...stamps, artists: { create: ids.map((artistId, i) => ({ artistId, isPrimary: i === 0, createdAt: now })) },
    } })).id;
  };
  const [alder, birch, cedar, dogwood] = [await show(['Alder', 'Support'], wien, 60), await show(['Birch'], praha, 62), await show(['Cedar'], brno, 64), await show(['Dogwood'], wien, 65)];
  const plan = (picks: number[], out = 59, back = 66): SavedPlan => ({ must: picks.slice(0, 1), length: null, days: { out: today + out * DAY, back: today + back * DAY }, picks });
  const told = (userId: number) => prisma.notification.findMany({ where: { userId, type: 'TRIP' }, select: { message: true, tripId: true, fromUserId: true } });
  const setting = (userId: number, key: string, value: string) => prisma.userSetting.upsert({ where: { userId_key: { userId, key } }, update: { value }, create: { userId, key, value, valueType: 'string', ...stamps } });
  const ids = async (userId: number) => (await friendTrips(userId)).map((t) => t.id);
  const bens = async () => (await friendTrips(ben))[0];

  // All that must stay hers, each in words that are found again
  await setHome(ann, { name: 'Secrethome, Nowhere', lat: 38.7, lon: -9.1 });
  await setting(ann, 'VISAS', JSON.stringify({ passport: 'zz', secret: 'secretvisa' }));
  await prisma.userArtist.create({ data: { userId: ann, artistId: artists.get('Support')!, playcount: 987654, favorite: true, ...stamps } });
  const trip = (await saveTrip(ann, 'Secretname', plan([alder, birch, cedar])))!.id;
  await describeTrip(ann, trip, { notes: 'secretnotes' });
  await prisma.userConcert.update({ where: { userId_concertId: { userId: ann, concertId: alder } }, data: { notes: 'secretmark', status: 'GOING' } });
  await prisma.tripFare.create({ data: { tripId: trip, key: 'secretkey', live: true, day: today, euros: 123456, minutes: 1, route: 'secretroute' } });
  await prisma.trip.update({ where: { id: trip }, data: { tickets: 'secretflight' } });

  console.log('Who sees it:');
  eq([await ids(ben), await joinTrip(ben, trip)], [[], null], 'nobody, until it is switched on');
  eq([await showTrip(ben, trip, true), await getSharing(ben, trip)], [false, null], 'and only its owner switches it on');
  await showTrip(ann, trip, true);
  eq([await ids(ben), await ids(cem), await ids(eve), await ids(ann)], [[trip], [trip], [], []], 'friends, whoever of them asked; not somebody who only asked to be one, and it is no friend’s for the owner');
  eq([await friendTrips(eve, { id: trip }), await joinTrip(eve, trip)], [[], null], 'nor by its number');

  console.log('What they see:');
  const seen = await bens();
  const at = (n: number) => today + n * DAY;
  eq(seen, {
    id: trip, friendId: ann, friend: `${P}ann`, title: `${P}Wien, ${P}Praha and ${P}Brno`, out: at(59), back: at(66),
    concerts: [[alder, 'Alder', 60, wien, 'Wien'], [birch, 'Birch', 62, praha, 'Praha'], [cedar, 'Cedar', 64, brno, 'Brno']].map(([id, who, day, , name]) => ({
      id, who: P + who, what: null, day: at(day as number), last: at(day as number), venue: 'Hall', delisted: false,
      city: seen?.concerts.find((c) => c.id === id)?.city, status: 'NONE', name,
    })).map(({ name: _, ...c }) => c),
    others: [], mine: null,
  } as typeof seen, 'the days, the cities and the concerts, and no more: a new field has to be thought about here');
  eq(seen.concerts.map((c) => [Object.keys(c.city), c.city.name, c.city.lat !== null]), [['Wien', true], ['Praha', true], ['Brno', false]].map(([n, known]) => [['key', 'name', 'lat', 'lon'], P + n, known]) as any, 'where the cities are, if anybody knows');
  eq(/secret|987654|123456|38\.7/i.test(JSON.stringify(seen)), false, 'not its name, the notes, the marks, the home, the visas, the prices, the flights she chose');
  await prisma.userArtist.create({ data: { userId: ben, artistId: artists.get('Support')!, playcount: 5, ...stamps } });
  eq((await bens()).concerts[0].who, `${P}Support`, 'a concert is named after the artists of the one who looks');
  await prisma.userArtist.create({ data: { userId: ben, artistId: artists.get('Alder')!, playcount: 0, extraPlays: 50, ...stamps } });
  eq((await bens()).concerts[0].who, `${P}Alder · ${P}Support`, 'the most played first, plays from Spotify included');

  console.log('Private:');
  await prisma.userConcert.update({ where: { userId_concertId: { userId: ann, concertId: birch } }, data: { isPrivate: true } });
  const less = await bens();
  eq([less.title, less.concerts.map((c) => c.id), JSON.stringify(less).includes('Praha')], [`${P}Wien and ${P}Brno`, [alder, cedar], false], 'a private concert is left out, and its city with it');
  const { concerts: held, ...sharing } = (await getSharing(ann, trip))!;
  eq(sharing, { shown: true, hidesAll: false, keptPrivate: [birch], friends: 2, company: [] }, 'the owner is told which');
  eq(held.map((c) => [c.id, c.status]), [[alder, 'GOING'], [birch, 'INTERESTED'], [cedar, 'INTERESTED']], 'of all that it holds, also what has no place on the map yet: friends see that too');
  await prisma.userConcert.updateMany({ where: { userId: ben, concertId: birch }, data: { isPrivate: true } });
  await setting(ann, 'MAP_PRIVACY_GLOBAL', 'true');
  eq([await ids(ben), await joinTrip(ben, trip), (await getSharing(ann, trip))!.hidesAll], [[], null, true], 'who hides all concerts from friends shows no trip');
  await setting(ann, 'MAP_PRIVACY_GLOBAL', 'false');
  await prisma.userConcert.updateMany({ where: { userId: ann, concertId: { in: [alder, cedar] } }, data: { isPrivate: true } });
  eq([await ids(ben), await joinTrip(ben, trip)], [[], null], 'with nothing but private concerts there is nothing to see');
  await prisma.userConcert.updateMany({ where: { userId: ann, concertId: { in: [alder, cedar] } }, data: { isPrivate: false } });

  console.log('Joining:');
  const both = await Promise.all([joinTrip(ben, trip), joinTrip(ben, trip)]);
  const copy = both[0]!.id;
  eq([both[1]!.id === copy, both.map((b) => b!.marked).sort(), await prisma.trip.count({ where: { userId: ben } })], [true, [0, 2], 1], 'pressed twice: one trip of their own');
  const his = (await getTrip(ben, copy))!;
  eq([his.name, his.notes, his.plan.days, his.plan.must, [...his.plan.picks].sort((a, b) => a - b)], [`${P}Wien and ${P}Brno`, null, { out: at(59), back: at(66) }, [], [alder, cedar]], 'with what they saw of it');
  eq((await prisma.trip.findUniqueOrThrow({ where: { id: copy } })).shown, false, 'which nobody sees until they say so');
  eq((await prisma.userConcert.findMany({ where: { userId: ben }, select: { status: true } })).map((m) => m.status), ['INTERESTED', 'INTERESTED'], 'its concerts are Interested');
  eq(await told(ann), [{ message: `${P}ben joined your trip “Secretname”`, tripId: trip, fromUserId: ben }], 'the owner hears of it, once');
  eq([(await bens()).mine, (await getSharing(ann, trip))!.company, (await getSharing(ben, copy))!.company], [copy, [{ name: `${P}ben`, trip: null }], [{ name: `${P}ann`, trip }]], 'both see who is in');
  await showTrip(ben, copy, true);
  const shownBack = (await friendTrips(ann))[0];
  eq([shownBack.id, shownBack.mine, (await getSharing(ann, trip))!.company[0].trip, (await joinTrip(ann, copy))!.id], [copy, trip, copy, trip], 'a copy that is shown too leads the owner to it, and joining it makes no second trip');
  await showTrip(ben, copy, false);
  await setting(cem, 'MAP_PRIVACY_GLOBAL', 'true');
  const cems = (await joinTrip(cem, trip))!.id;
  eq([(await told(ann)).length, (await getSharing(ann, trip))!.company.map((c) => c.name), (await getSharing(cem, cems))!.company.map((c) => c.name)], [1, [`${P}ben`], [`${P}ann`]], 'who hides from friends joins without a word');
  await setting(cem, 'MAP_PRIVACY_GLOBAL', 'false');
  eq([(await getSharing(ann, trip))!.company.map((c) => c.name), (await bens()).others, (await getSharing(ben, copy))!.company.map((c) => c.name)], [[`${P}ben`, `${P}cem`], [], [`${P}ann`]], 'and is seen once they don’t; but nobody hears of people who aren’t their friends');
  await friends(ben, cem);
  eq([(await bens()).others, (await getSharing(ben, copy))!.company.map((c) => c.name)], [[`${P}cem`], [`${P}ann`, `${P}cem`]], 'two friends who both joined see each other');
  await deleteTrip(cem, cems);
  eq([(await getSharing(ann, trip))!.company.map((c) => c.name), (await friendTrips(cem))[0].mine], [[`${P}ben`], null], 'who deletes their trip is out');
  await joinTrip(cem, trip);
  await setting(cem, 'MAP_PRIVACY_GLOBAL', 'false');
  await deleteTrip(ben, copy);
  await joinTrip(ben, trip);
  eq((await told(ann)).filter((m) => m.fromUserId === ben).length, 1, 'joining again is no second message');
  const again = (await bens()).mine!;

  console.log('A copy is its own:');
  await changePlan(ann, trip, 1, plan([dogwood], 63, 67));
  eq([(await getTrip(ben, again))!.plan.days.out, (await bens()).concerts.map((c) => c.id)], [at(59), [dogwood]], 'a change of the original is seen there, and leaves the copy as it is');
  await showTrip(ann, trip, false);
  eq([await ids(ben), await joinTrip(cem, trip), (await getTrip(ben, again)) !== null, (await getSharing(ben, again))!.company.map((c) => c.name), (await getSharing(ann, trip))!.company.map((c) => c.name)], [[], null, true, [`${P}cem`], [`${P}ben`, `${P}cem`]],
    'switched off: the trip is gone for them, and so is its owner; the copy stays');
  await showTrip(ann, trip, true);
  await prisma.friendship.deleteMany({ where: { userId: ann, friendId: ben } });
  eq([await ids(ben), await friendTrips(ben, { id: trip }), await joinTrip(ben, trip), (await getTrip(ben, again)) !== null, (await getSharing(ben, again))!.company.map((c) => c.name), (await getSharing(ann, trip))!.company.map((c) => c.name)], [[], [], null, true, [`${P}cem`], [`${P}cem`]],
    'no longer friends: the same, and neither sees the other in');
  await friends(ben, ann);
  await deleteTrip(ann, trip);
  eq([await ids(ben), (await getSharing(ben, again))!.company.map((c) => c.name)], [[], [`${P}cem`]], 'deleted: gone too, and those who joined are still together');
  await restoreTrip(ann, trip);
  eq(await ids(ben), [trip], 'and back, with Undo');
  await deleteTrip(ben, again);
  await prisma.cityMapping.update({ where: { id: wien }, data: { originalCity: 'W'.repeat(150) } });
  eq((await getTrip(ben, (await joinTrip(ben, trip))!.id))!.name, 'W'.repeat(100), 'cities with long names make a name that can be stored');
  await prisma.trip.update({ where: { id: trip }, data: { dayOut: at(-9), dayBack: at(-1) } });
  eq([await ids(ben), await joinTrip(cem, trip)], [[], null], 'a trip that is over is nobody’s to join');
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
