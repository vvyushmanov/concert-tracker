/**
 * Integration test for the countries nobody had before (lib/newCountries.ts, #361): which are still
 * waiting for their first crawl. Against a test database (tools/test-db.sh):
 *   npx tsx tests/new-countries.test.ts
 */
import './require-test-db';
import { newCountries } from '@/lib/newCountries';
import { onTheWay } from '@/lib/onTheWay';
import { prisma } from '@/lib/prisma';

const P = '__test_new_countries_';
const now = Math.floor(Date.now() / 1000);
const HOUR = 3600;
const DAY = 24 * HOUR;
let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function cleanup() {
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.concert.deleteMany({ where: { eventUrl: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
}

async function main() {
  await cleanup();
  const stamps = { createdAt: now, updatedAt: now };
  const user = async (name: string) => (await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', ...stamps } })).id;
  const country = async (code: string) => (await prisma.country.create({ data: { name: P + code, code, ...stamps } })).id;
  const pick = (userId: number, countryId: number, ago = 0) => prisma.userActiveCountry.create({ data: { userId, countryId, createdAt: now - ago } });
  const page = (name: string, more: object = {}) => prisma.ingestBatch.create({ data: { batchId: P + name, status: 'DONE', payload: '[]', createdAt: now, finishedAt: now, ...more } });
  const concert = async (countryId: number, name: string, days: number, source = `cm:${P}${name}`) => {
    const city = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId, ...stamps } });
    const mapping = await prisma.cityMapping.create({ data: { originalCity: P + name, cityNormalizedId: city.id, countryId, source: 'manual', ...stamps } });
    const at = now + days * DAY;
    await prisma.concert.create({ data: { eventName: name, eventUrl: P + name, dateStart: at, dateEnd: at, venue: 'Hall', performers: '[]', ticketLinks: '[]', cityMappingId: mapping.id, countryId, ...stamps, sources: { create: { sourceId: source, eventUrl: P + name, lastSeenAt: now } } } });
  };
  const [ann, bob] = [await user('ann'), await user('bob')];
  const coming = async (who = ann) => (await newCountries(who, now)).map((c) => c.code).join();

  eq(await coming(), '', 'no countries: none on their way');
  const [xa, xb] = [await country('xa'), await country('xb')];
  await pick(ann, xa);
  await pick(bob, xb);
  eq([await coming(), await coming(bob)], ['xa', 'xb'], 'one nobody had before: only for those who have it on their list');

  await page('run-xa-p1', { status: 'PENDING', finishedAt: null });
  eq(await coming(), 'xa', 'its first page has arrived but is not stored yet: still on its way');
  await page('run-xb-p1');
  eq([await coming(), await coming(bob)], ['xa', ''], 'the first page of a country is stored: it is there, and no other one');
  await prisma.ingestBatch.update({ where: { batchId: `${P}run-xa-p1` }, data: { batchId: `${P}run-xa-p1-late`, status: 'PARTIAL', finishedAt: now } });
  eq(await coming(), '', '  also one that came late, or was stored in part');

  await pick(ann, await country('xc'), 35 * HOUR);
  eq(await coming(), 'xc', 'a day and a half is time enough for the crawler');
  await prisma.userActiveCountry.updateMany({ where: { userId: ann }, data: { createdAt: now - 37 * HOUR } });
  eq(await coming(), '', '  after that it has no concerts, or the crawler is down: nothing is promised');
  const xd = await country('xd');
  await pick(bob, xd, 90 * DAY);
  await pick(ann, xd);
  eq(await coming(), '', 'somebody else has had it for long: not new, whoever adds it today');

  const [xe, xf] = [await country('xe'), await country('xf')];
  await pick(ann, xe);
  await pick(ann, xf);
  await concert(xe, 'past', -40);
  await concert(xf, 'ahead', 40);
  eq(await coming(), 'xe', 'one with concerts ahead has something to show; old ones are from when somebody had it once');
  await pick(ann, await country('xg'));
  await concert((await prisma.country.findUniqueOrThrow({ where: { code: 'xg' } })).id, 'found', 40, `web:${P}1:2027-01-01`);
  eq(await coming(), 'xe,xg', 'what a search has found of one artist there is no crawl (#344)');

  console.log('\nwhat it says');
  eq(onTheWay(['Iceland']), "We haven't looked for concerts in Iceland yet. They come with the next search, usually within half a day.", 'one');
  eq(onTheWay(['Iceland', 'Malta', 'Norway']).split('.')[0], "We haven't looked for concerts in Iceland, Malta, and Norway yet", 'several');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
