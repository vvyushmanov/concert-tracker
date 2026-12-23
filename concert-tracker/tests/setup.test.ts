/**
 * Integration test for the setup of the first sign-in (#198): who gets it, where it goes on, when it
 * is over, and what it offers. The pages are in ui-tests/welcome.spec.ts.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/setup.test.ts
 */
import './require-test-db';
import { createInvite, join } from '@/lib/invites';
import { setHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { countryChoices, endSetup, getSetup, playingSoon, setSetup } from '@/lib/setup';
import { addUser } from '@/lib/users';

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

async function main() {
  await cleanup();
  try {
    await whoAndWhere();
    await countries();
    await artists();
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main();
