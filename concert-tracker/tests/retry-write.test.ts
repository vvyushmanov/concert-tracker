/** A save that meets another write of the user's row is done again (lib/retryWrite.ts). Needs the test database. */
import './require-test-db';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';

let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  console.log(`  ${ok ? '✅' : '❌'} ${what}`);
};
const NAME = '__test_retry_write';

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const country = await prisma.country.findFirstOrThrow();
  const place = await prisma.cityNormalized.create({ data: { normalizedCity: NAME, countryId: country.id, createdAt: now, updatedAt: now } });
  const city = await prisma.cityMapping.create({ data: { originalCity: NAME, cityNormalizedId: place.id, countryId: country.id, source: 'manual', createdAt: now, updatedAt: now } });
  const user = await prisma.user.create({ data: { username: NAME, hashedPassword: 'x', createdAt: now, updatedAt: now } });
  const concert = await prisma.concert.create({
    data: { eventName: NAME, eventUrl: `https://example.com/${NAME}`, dateStart: now, dateEnd: now, venue: 'x', performers: '[]', ticketLinks: '[]', cityMappingId: city.id, countryId: country.id, createdAt: now, updatedAt: now },
  });
  try {
    let runs = 0;
    let visit = now;
    /** What an upsert does, with the user's row changed between its read and its write. */
    const save = () =>
      prisma.$transaction(async (tx) => {
        await tx.userConcert.findUnique({ where: { userId_concertId: { userId: user.id, concertId: concert.id } } });
        if (++runs === 1) await prisma.user.update({ where: { id: user.id }, data: { lastLoadAt: ++visit } });
        return tx.userConcert.create({ data: { userId: user.id, concertId: concert.id, status: 'GOING', createdAt: now, updatedAt: now } });
      });
    const refused = await save().then(() => '', (e: Error) => e.message);
    check(/1020/.test(refused), 'the database refuses the save');
    check((await prisma.userConcert.count({ where: { userId: user.id } })) === 0, 'and wrote nothing');
    runs = 0;
    check((await retryWrite(save)).status === 'GOING' && runs === 2, 'done again, it is saved');

    // Someone else inserts the row between the look-up and the insert (#68).
    const key = { userId: user.id, concertId: concert.id };
    const row = { ...key, status: 'GOING' as const, createdAt: now, updatedAt: now };
    await prisma.userConcert.deleteMany({ where: key });
    runs = 0;
    const found = await retryWrite(async () => {
      const there = await prisma.userConcert.findUnique({ where: { userId_concertId: key } });
      if (++runs === 1) await prisma.userConcert.create({ data: row });
      return there ?? prisma.userConcert.create({ data: row });
    });
    check(found.concertId === concert.id && runs === 2, 'a row someone else just added is found the second time');

    // The concert is merged into another one between the look-up and the insert (#162).
    const { id, ...fields } = await prisma.concert.findUniqueOrThrow({ where: { id: concert.id } });
    const merged = await prisma.concert.create({ data: { ...fields, eventUrl: `${fields.eventUrl}-2` } });
    runs = 0;
    const into = await retryWrite(async () => {
      const to = (await prisma.concert.findUnique({ where: { id: merged.id } })) ? merged.id : id;
      if (++runs === 1) await prisma.concert.delete({ where: { id: merged.id } });
      return prisma.userConcert.upsert({ where: { userId_concertId: { userId: user.id, concertId: to } }, update: { status: 'INTERESTED' }, create: { ...row, concertId: to } });
    });
    check(into.concertId === id && into.status === 'INTERESTED' && runs === 2, 'a concert that has just been merged away is looked up again');

    runs = 0;
    const other = await retryWrite(async () => { runs++; throw new Error('no'); }).then(() => '', (e: Error) => e.message);
    check(other === 'no' && runs === 1, 'another error is not tried again');
    runs = 0;
    await retryWrite(async () => { runs++; throw new Error('MysqlError { code: 1020 }'); }).catch(() => {});
    check(runs === 4, 'and it gives up after four times');
    runs = 0;
    await retryWrite(async () => { if (++runs === 1) throw new Error('Raw query failed. Code: `1020`. Message: `Record has changed since last read`'); });
    check(runs === 2, 'a raw query says it in other words');
  } finally {
    await prisma.userConcert.deleteMany({ where: { userId: user.id } });
    await prisma.concert.delete({ where: { id: concert.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.cityMapping.delete({ where: { id: city.id } });
    await prisma.cityNormalized.delete({ where: { id: place.id } });
    await prisma.$disconnect();
  }
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
