/**
 * Integration test for GET /api/ingest/countries: the countries the scraper agent crawls are
 * the ones users have active (#11). Needs a test database (tools/test-db.sh):
 *   npx tsx tests/ingest-countries.test.ts
 */
import './require-test-db';
import { prisma } from '@/lib/prisma';

const TOKEN = 'test-ingest-countries-token';
process.env.INGEST_TOKEN = TOKEN;

const P = 'test-ingest-countries-';
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

async function cleanup() {
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // their countries cascade
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
}

async function main() {
  const { GET } = await import('@/app/api/ingest/countries/route');
  await cleanup(); // of a run that was cut off

  const get = async (token: string | null = TOKEN) => {
    const headers: Record<string, string> = token === null ? {} : { authorization: `Bearer ${token}` };
    const res = await GET(new Request('http://localhost/api/ingest/countries', { headers }));
    return { status: res.status, body: await res.json() };
  };
  const user = (name: string) => prisma.user.create({ data: { username: `${P}${name}`, hashedPassword: 'x', createdAt: 0, updatedAt: 0 } });
  const country = (code: string, active = true) => prisma.country.create({ data: { name: `${P}${code}`, code, active, createdAt: 0, updatedAt: 0 } });
  const pick = (userId: number, countryId: number) => prisma.userActiveCountry.create({ data: { userId, countryId } });

  console.log('— the token —');
  check((await get(null)).status === 401 && (await get('wrong')).status === 401, 'none or a wrong one: 401');
  delete process.env.INGEST_TOKEN;
  check((await get()).status === 503, 'none set on the server: 503');
  process.env.INGEST_TOKEN = TOKEN;

  console.log('— the union —');
  const before: string[] = (await get()).body.countries; // of the seed
  // Codes no country has
  const [both, one, off, nobody] = [await country('x1'), await country('x2'), await country('x3', false), await country('x4')];
  const [a, b, none] = [await user('a'), await user('b'), await user('none')];
  await pick(a.id, both.id);
  await pick(b.id, both.id);
  await pick(b.id, one.id);
  await pick(b.id, off.id);
  const added = async () => (await get()).body.countries.filter((c: string) => !before.includes(c)).join();
  check(await added() === 'x1,x2,x3', `every country a user has active, once, whatever the admin's default; not one nobody has (${nobody.code}), and nothing from a user without any (${none.username})`);

  await prisma.userActiveCountry.deleteMany({ where: { userId: b.id } });
  check(await added() === 'x1', 'a country goes when its last user drops it, not before');
  await pick(none.id, nobody.id);
  check(await added() === 'x1,x4', 'a country just enabled is there at once');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
