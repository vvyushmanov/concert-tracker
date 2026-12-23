/**
 * Made-up concerts by the hundred, on top of ux/seed.ts: the concerts page as someone with a
 * long list has it (#12). `npm run ux:measure` says what it costs.
 *
 *   eval "$(tools/test-db.sh up ui)" && cd concert-tracker
 *   npm run ux:seed && npm run ux:seed-many -- 1000
 *
 * The numbers follow production: how many artists are on a bill (a few festivals have most of
 * them), three dates to a tour, 10,000 concerts more that are nobody's.
 */
import { PrismaClient } from '@prisma/client';

const dbName = new URL(process.env.DATABASE_URL ?? 'mysql://none/none').pathname.slice(1);
if (!dbName.endsWith('_test')) {
  console.error(`ux:seed-many needs a database named *_test (got "${dbName}"). See tools/test-db.sh.`);
  process.exit(1);
}
const want = Number(process.argv[2] ?? 312);
if (!Number.isInteger(want) || want < 1) throw new Error('How many concerts?');

/** Concerts nobody on the list follows. More of them don't fit the test database's memory. */
const OTHERS = 10_000;

const prisma = new PrismaClient();
const DAY = 86400;
const now = Math.floor(Date.now() / 1000);
const today = Math.floor(now / DAY) * DAY;
const stamps = { createdAt: now - 40 * DAY, updatedAt: now - 40 * DAY };

/** [artists on the bill, how many concerts of 312 have that many]. */
const BILLS: [number, number][] = [
  [1, 69], [2, 48], [3, 124], [4, 37], [5, 3], [7, 3], [10, 3], [13, 4], [18, 2], [23, 5], [31, 5], [50, 3], [75, 3], [94, 2], [307, 1],
];
/** The n-th of them, in an order that spreads the sizes and is the same on every run. */
const billOf = (n: number) => {
  let k = (n * 89) % 312;
  for (const [size, count] of BILLS) if ((k -= count) < 0) return size;
  return 3;
};

async function inBatches<T>(rows: T[], create: (batch: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += 2000) await create(rows.slice(i, i + 2000));
}

async function main() {
  const admin = await prisma.user.findUniqueOrThrow({ where: { username: 'admin' }, include: { activeCountries: true } });
  const cities = await prisma.cityMapping.findMany({ where: { countryId: { in: admin.activeCountries.map((c) => c.countryId) } } });
  const mbid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  const names = Array.from({ length: 8000 }, (_, i) => `Bulk Band ${String(i + 1).padStart(4, '0')}`);
  await inBatches(names, (batch) =>
    prisma.artist.createMany({
      skipDuplicates: true,
      data: batch.map((name, i) => ({
        name, mbid: mbid(i), mbidSource: 'musicbrainz', mbidCheckedAt: stamps.createdAt, imageCheckedAt: stamps.createdAt, ...stamps,
        ...(i % 4 === 0 && { imageUrl: `https://assets.fanart.tv/fanart/music/${mbid(i)}/artistthumb/x.jpg`, imageSource: 'fanart' }),
      })),
    })
  );
  const artists = await prisma.artist.findMany({ where: { name: { startsWith: 'Bulk Band ' } }, orderBy: { name: 'asc' } });
  const followed = artists.slice(0, Math.min(2000, Math.max(20, Math.round(want * 0.85))));
  const others = artists.slice(2000);
  await prisma.userArtist.createMany({
    skipDuplicates: true,
    data: followed.map((a, i) => ({ userId: admin.id, artistId: a.id, playcount: 2000 - i, playcount12month: 600, recent: i < 100, ...stamps })),
  });

  const line = (n: number, mine: boolean) => {
    const tour = Math.floor(n / 3);
    const size = mine ? billOf(tour) : 3;
    const lead = mine ? followed[tour % followed.length] : others[tour % others.length];
    return [lead, ...Array.from({ length: size - 1 }, (_, k) => others[(tour * 31 + k * 7 + 1) % others.length])].filter((a, i, all) => all.indexOf(a) === i);
  };
  const concerts = Array.from({ length: want + OTHERS }, (_, n) => {
    const mine = n < want;
    const bill = line(n, mine);
    const city = cities[(n * 7) % cities.length];
    const dateStart = today + (1 + ((n * 37) % 360)) * DAY;
    return {
      bill,
      data: {
        eventName: `${bill[0].name} - Long Winter Tour 2027`, eventUrl: `https://en.concerts-metal.com/concert_-_bulk_band_long_winter_tour_-_city-${900000 + n}.html`,
        dateStart, dateEnd: dateStart + (bill.length > 20 ? 2 : 0) * DAY, venue: `Venue ${n % 60} Hall`, cityMappingId: city.id, countryId: city.countryId,
        imageUrl: `https://www.concerts-metal.com/images/flyers/202702/${900000 + n}.jpg`, organizer: 'Example Concerts', organizerUrl: 'https://example.com/organizer',
        performers: JSON.stringify(bill.map((a) => a.name)),
        ticketLinks: n % 3 ? '[]' : JSON.stringify([{ url: `lkt_${900000 + n}.html`, vendor: 'Ticketladen', price: '34.5 EUR' }]),
        ...stamps,
      },
    };
  });
  await inBatches(concerts, (batch) => prisma.concert.createMany({ data: batch.map((c) => c.data) }));
  const ids = new Map((await prisma.concert.findMany({ select: { id: true, eventUrl: true } })).map((c) => [c.eventUrl, c.id]));
  await inBatches(
    concerts.flatMap(({ bill, data }) => bill.map((a, k) => ({ concertId: ids.get(data.eventUrl)!, artistId: a.id, isPrimary: k === 0, ...stamps }))),
    (data) => prisma.artistConcert.createMany({ data })
  );
  console.log(`added ${want} concerts of ${followed.length} followed artists, and ${OTHERS} of others, to ${dbName}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
