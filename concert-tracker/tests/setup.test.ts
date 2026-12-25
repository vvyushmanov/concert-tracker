/**
 * Integration test for the setup of the first sign-in (#198): who gets it, where it goes on, when it
 * is over, and what it offers. The pages are in ui-tests/welcome.spec.ts.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/setup.test.ts
 */
import './require-test-db';
import { linkAccount } from '@/lib/identities';
import { createInvite, join } from '@/lib/invites';
import { setHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { beginning, beginSetup, countryChoices, endSetup, fromFriend, getSetup, playingSoon, setSetup } from '@/lib/setup';
import { getMore, stepsFor } from '@/lib/setupMore';
import type { Step } from '@/lib/setupSteps';
import { listedUsers, setListed } from '@/lib/spotify/account';
import { setVisas } from '@/lib/trips/visaSettings';
import { addUser } from '@/lib/users';

process.env.AUTH_SECRET ??= 'setup-test';
const P = '__test_setup_';
const now = Math.floor(Date.now() / 1000);
const stamps = { createdAt: now, updatedAt: now };
const DAY = 86_400;

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function cleanup() {
  await prisma.settingAuditLog.deleteMany({ where: { newValue: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.country.deleteMany({ where: { code: { startsWith: 'zz' } } });
}
const newUser = (name: string) => prisma.$transaction((tx) => addUser(tx, { username: P + name, hashedPassword: '', role: 'USER' }, now)).then((u) => u.id);
const country = (name: string, code: string) => prisma.country.create({ data: { name: P + name, code, ...stamps } }).then((c) => c.id);

async function whoAndWhere() {
  console.log('\nwho gets it, and where it goes on');
  const old = await prisma.user.create({ data: { username: `${P}old`, hashedPassword: '', ...stamps } });
  eq(await getSetup(old.id), null, 'nobody who was here before it');
  await setSetup(old.id, 'artists', now);
  eq(await getSetup(old.id), null, '  and naming a step begins nothing');

  const made = await newUser('made');
  eq(await getSetup(made), 'city', 'a user made by an admin, from the first step');
  const { token } = await createInvite(old.id, now);
  const joined = await join(token, `${P}joined`, 'google', { subject: `${P}sub`, name: 'j@example.com' }, now);
  eq(joined.kind === 'joined' && (await getSetup(joined.userId)), 'city', 'somebody who joined by an invitation, too');

  await setSetup(made, 'artists', now);
  eq(await getSetup(made), 'artists', 'it goes on where they were');
  await prisma.userSetting.updateMany({ where: { userId: made, key: 'SETUP' }, data: { value: 'a step of tomorrow' } });
  eq(await getSetup(made), 'city', 'a step this version has not: from the beginning');
  await endSetup(made);
  await setSetup(made, 'news', now);
  eq(await getSetup(made), null, 'over is over, also when a late request names a step');

  if (joined.kind !== 'joined') return;
  const begun = async (userId: number) => {
    const { first, friend } = await beginning(userId);
    return [first, friend && friend.username.slice(P.length), friend?.hides ?? null];
  };
  eq(await begun(joined.userId), [true, 'old', false], 'the first time, and who invited them');
  eq(await begun(old.id), [false, null, null], 'nobody invited whoever was here before');
  await endSetup(joined.userId);
  await beginSetup(joined.userId, 'artists', now + 60);
  eq([await getSetup(joined.userId), ...(await begun(joined.userId))], ['artists', false, 'old', false], 'once more, from the step they want: not the first time any more');
  await beginSetup(joined.userId, 'city', now + 61);
  eq(await getSetup(joined.userId), 'city', '  also in the middle of it');
  await prisma.userSetting.create({ data: { userId: old.id, key: 'MAP_PRIVACY_GLOBAL', value: 'true', valueType: 'bool', ...stamps } });
  eq(await begun(joined.userId), [false, 'old', true], 'a friend who hides their concerts');
  await prisma.friendship.deleteMany({ where: { friendId: joined.userId } });
  eq(await begun(joined.userId), [false, null, null], 'and one who is none any more');
}

async function countries() {
  console.log('\ncountries');
  const user = await newUser('countries');
  const mine = await country('Mine', 'zz1');
  await country('Other', 'zz2');
  await prisma.userActiveCountry.create({ data: { userId: user, countryId: mine, createdAt: now } });
  const ours = (choices: Awaited<ReturnType<typeof countryChoices>>) => choices.filter((c) => c.code.startsWith('zz')).map((c) => [c.name.slice(P.length), c.chosen]);
  eq(ours(await countryChoices(user)), [['Mine', true], ['Other', false]], 'all there are, and which are theirs');

  // A country nobody has added yet
  const code = 'pt';
  const had = await prisma.country.findUnique({ where: { code } });
  await setHome(user, { name: 'Lisbon, Portugal', lat: 38.7, lon: -9.1 });
  const [first, ...rest] = await countryChoices(user);
  eq([first.name, first.code, first.id, first.chosen], ['Portugal', code, had?.id ?? null, false], 'the one they live in comes first');
  eq(rest.some((c) => c.code === code), false, '  and only once');
  await setHome(user, { name: 'Somewhere, Nowhere at all', lat: 1, lon: 1 });
  eq((await countryChoices(user)).some((c) => c.name === 'Nowhere at all'), false, 'a place in no known country adds none');
}

async function artists() {
  console.log('\nwho plays soon');
  const user = await newUser('artists');
  const [here, there] = [await country('Here', 'zz3'), await country('There', 'zz4')];
  const normalized = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}city`, countryId: here, ...stamps } });
  const city = await prisma.cityMapping.create({ data: { originalCity: `${P}City`, cityNormalizedId: normalized.id, countryId: here, source: 'manual', ...stamps } });
  const artist = async (name: string) => (await prisma.artist.create({ data: { name: P + name, ...stamps } })).id;
  let n = 0;
  const concert = (artistId: number, countryId: number, days: number, more: { isPrimary?: boolean; delistedAt?: number } = {}) => {
    const day = now + days * DAY;
    const { isPrimary = true, delistedAt } = more;
    return prisma.concert.create({
      data: { eventName: `${P}${++n}`, eventUrl: `https://example.com/${P}${n}`, dateStart: day, dateEnd: day, venue: 'Hall', performers: '[]', ticketLinks: '[]', cityMappingId: city.id, countryId, delistedAt, artists: { create: { artistId, isPrimary } }, ...stamps },
    });
  };
  const [busy, one, abroad, support, past, gone] = [await artist('busy'), await artist('one'), await artist('abroad'), await artist('support'), await artist('past'), await artist('gone')];
  await concert(busy, here, 10);
  await concert(busy, here, 11);
  await concert(one, here, 12);
  for (const day of [10, 11, 12]) await concert(abroad, there, day);
  await concert(support, here, 10, { isPrimary: false });
  await concert(past, here, -10);
  await concert(gone, here, 10, { delistedAt: now });
  await prisma.userActiveCountry.create({ data: { userId: user, countryId: here, createdAt: now } });
  await prisma.userArtist.create({ data: { userId: user, artistId: one, ...stamps } });

  const names = async (take?: number) => (await playingSoon(user, take)).map((a) => [a.name.slice(P.length), a.concerts, a.following]);
  eq(await names(), [['busy', 2, false], ['one', 1, true]], 'headliners of concerts ahead in their countries, the most first, and whom they follow');
  eq(await names(1), [['busy', 2, false]], '  and no more than asked for');
  await prisma.userActiveCountry.deleteMany({ where: { userId: user } });
  eq((await names(1000)).filter(([name]) => ['abroad', 'busy', 'one'].includes(name as string)).map(([name]) => name), ['abroad', 'busy', 'one'], 'no country chosen: all of them, as on the concerts page');
}

async function friendsArtists() {
  console.log('\nwhom a friend wants to see');
  const [me, friend] = [await newUser('me'), await newUser('friend')];
  const land = await country('Land', 'zz5');
  const normalized = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}town`, countryId: land, ...stamps } });
  const city = await prisma.cityMapping.create({ data: { originalCity: `${P}Town`, cityNormalizedId: normalized.id, countryId: land, source: 'manual', ...stamps } });
  const marked = async (name: string, status: 'NONE' | 'INTERESTED' | 'GOING', { days = 10, isPrivate = false } = {}) => {
    const artist = await prisma.artist.create({ data: { name: P + name, ...stamps } });
    const day = now + days * DAY;
    await prisma.concert.create({
      data: {
        eventName: P + name, eventUrl: `https://example.com/${P}${name}`, dateStart: day, dateEnd: day, venue: 'Hall', performers: '[]', ticketLinks: '[]', cityMappingId: city.id, countryId: land,
        artists: { create: { artistId: artist.id, isPrimary: true } }, userInteractions: { create: { userId: friend, status, isPrivate, ...stamps } }, ...stamps,
      },
    });
  };
  await marked('f-going', 'GOING');
  await marked('f-interested', 'INTERESTED');
  await marked('f-private', 'GOING', { isPrivate: true });
  await marked('f-none', 'NONE');
  await marked('f-past', 'GOING', { days: -10 });
  const names = async (hides: boolean) => (await fromFriend(me, { id: friend, username: 'friend', hides })).map((a) => a.name.slice(P.length)).sort();
  eq(await names(false), ['f-going', 'f-interested'], 'the concerts ahead that they show their friends: nothing private, nothing without a mark');
  eq(await names(true), [], 'nothing of a friend who hides their concerts');
}

async function lastStep() {
  console.log('\nthe last step');
  const APP = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];
  const had = await prisma.setting.findMany({ where: { key: { in: APP } } });
  const hadPortugal = await prisma.country.count({ where: { code: 'pt' } });
  const app = async (value: string) => {
    for (const key of APP) await prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value, valueType: 'string', ...stamps } });
  };
  try {
    await app('');
    const user = await newUser('last');
    const has = async (at: Step) => {
      const more = await getMore(user);
      return [more.google !== null, more.passport?.countries.map((c) => c.name.replace(P, '')) ?? null, (await stepsFor(user, at, more)).length];
    };
    eq(await has('artists'), [false, null, 4], 'no app at Google and no home city: there is none');
    eq(await has('city'), [false, null, 5], '  but at the city it may still come');
    const portugal = await prisma.country.upsert({ where: { code: 'pt' }, update: {}, create: { name: 'Portugal', code: 'pt', ...stamps } });
    await setHome(user, { name: 'Lisbon, Portugal', lat: 38.7, lon: -9.1 });
    await prisma.userActiveCountry.create({ data: { userId: user, countryId: portugal.id, createdAt: now } });
    eq(await has('news'), [false, null, 4], 'only the country they live in: a passport says nothing');
    await prisma.userActiveCountry.create({ data: { userId: user, countryId: await country('Far', 'zz6'), createdAt: now } });
    eq(await has('news'), [false, ['Far'], 5], 'another one: the passport is asked for');
    await setVisas(user, { passport: 'pt', own: {} });
    eq([await has('news'), await has('city')], [[false, null, 4], [false, null, 4]], 'once it is set, it is not');
    await app('x');
    eq(await has('news'), [true, null, 5], 'Google, where the server has an app');
    eq((await getMore(user)).google, { password: false }, '  and whether it would be their only spare way in');
    await linkAccount(user, 'google', { subject: `${P}last`, name: 'l@example.com' }, now);
    eq(await has('news'), [false, null, 4], 'once it is connected, it is not there');

    eq((await listedUsers(user)).has(user), false, "nobody is on Spotify's list by themselves");
    await setListed(user, true);
    await setListed(user, true);
    eq([(await listedUsers(user)).has(user), (await listedUsers()).has(user)], [true, true], '  until an admin says so');
    await setListed(user, false);
    eq((await listedUsers()).has(user), false, '  or takes it back');
  } finally {
    if (!hadPortugal) { // other tests make it themselves
      await prisma.userActiveCountry.deleteMany({ where: { country: { code: 'pt' } } });
      await prisma.country.deleteMany({ where: { code: 'pt' } });
    }
    await prisma.setting.deleteMany({ where: { key: { in: APP } } });
    if (had.length) await prisma.setting.createMany({ data: had });
  }
}

async function main() {
  await cleanup();
  try {
    await whoAndWhere();
    await countries();
    await artists();
    await friendsArtists();
    await lastStep();
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main();
