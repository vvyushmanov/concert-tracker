/**
 * Adding a country (lib/addCountry.ts, #68, #70): a user who adds one to their own list changes
 * nobody else's, and the country and its place on the list are stored together or not at all.
 * Needs a test database (tools/test-db.sh):
 *   npx tsx tests/add-country.test.ts
 */
import './require-test-db';
import { addCountry, addedMessage, UnknownCountryError } from '@/lib/addCountry';
import { prisma } from '@/lib/prisma';

let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

const USERS = ['__test_addcountry_a', '__test_addcountry_b'];
const CODES = ['is', 'no', 'mt', 'lu', 'uk']; // the seed has none of them
async function cleanup() {
  await prisma.user.deleteMany({ where: { username: { in: USERS } } }); // their lists cascade
  await prisma.country.deleteMany({ where: { code: { in: CODES } } });
}

const country = (code: string) => prisma.country.findUnique({ where: { code } });
const listed = (userId: number, code: string) => prisma.userActiveCountry.count({ where: { userId, country: { code } } });
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

async function main() {
  await cleanup(); // of a run that was cut off
  const now = Math.floor(Date.now() / 1000);
  const [a, b] = await Promise.all(USERS.map((username) => prisma.user.create({ data: { username, hashedPassword: 'x', createdAt: now, updatedAt: now } })));

  console.log('— a user adds a country —');
  const iceland = await addCountry(' Iceland ', a.id);
  check(iceland.created && iceland.country.name === 'Iceland' && iceland.country.code === 'is', 'a new one is created');
  check(addedMessage(iceland) === 'Added Iceland (is)', `and says so (${addedMessage(iceland)})`);
  check((await listed(a.id, 'is')) === 1 && (await listed(b.id, 'is')) === 0, "on this user's list, on nobody else's");
  const again = await addCountry('ISL', a.id);
  check(!again.created && again.country.id === iceland.country.id && (await listed(a.id, 'is')) === 1, 'a second time changes nothing');
  check(addedMessage(again) === 'Country Iceland (is) already exists', `and says so (${addedMessage(again)})`);

  console.log('— an admin adds one —');
  const norway = await addCountry('no');
  check(norway.created && norway.country.name === 'Norway', 'it is created');
  check((await prisma.userActiveCountry.count({ where: { countryId: norway.country.id } })) === 0, "on nobody's list");

  console.log('— a country stored under a name of its own —');
  await prisma.country.create({ data: { name: 'Luxemburg', code: 'lu', createdAt: now, updatedAt: now } });
  for (const text of ['Luxemburg', 'Luxembourg', 'LU']) {
    const found = await addCountry(text, b.id);
    check(!found.created && found.country.name === 'Luxemburg', `${text} is that one`);
  }

  // Under a code that is none, as COUNTRY_CODES could make one
  const uk = await prisma.country.create({ data: { name: 'UK', code: 'uk', createdAt: now, updatedAt: now } });
  check((await addCountry('UK', b.id)).country.id === uk.id, 'UK is that one, whatever its code');
  await prisma.userActiveCountry.deleteMany({ where: { countryId: uk.id } });
  await prisma.country.delete({ where: { id: uk.id } });
  const dutch = await addCountry('Holland', b.id);
  check(dutch.country.code === 'nl' && dutch.country.name === 'Netherlands', 'Holland is the Netherlands');

  console.log('— two at the same moment —');
  await prisma.userActiveCountry.deleteMany({ where: { country: { code: 'is' } } });
  await prisma.country.delete({ where: { code: 'is' } });
  const both = await Promise.all([addCountry('Iceland', a.id), addCountry('is', b.id)]);
  check(both[0].country.id === both[1].country.id && both.filter((r) => r.created).length === 1, 'one country');
  check((await listed(a.id, 'is')) === 1 && (await listed(b.id, 'is')) === 1, "on both users' lists");

  console.log('— what goes wrong —');
  const unknown = await failure(addCountry('Narnia'));
  check(unknown instanceof UnknownCountryError && unknown.message === "unknown country 'Narnia'", 'no such country');
  check((await failure(addCountry('Malta', 2_000_000))) instanceof Error, 'a user who is gone: an error');
  check((await country('mt')) === null, 'and no country nobody asked for');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
