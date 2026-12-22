/**
 * Demo data for the UX tools: a few followed artists, concerts in several countries,
 * friends, a friend request and notifications, for the seeded admin. Names include
 * Cyrillic and Latin Extended, to check the fonts. No images: nothing is fetched.
 *
 *   eval "$(tools/test-db.sh up)" && (cd concert-tracker && npm run ux:seed)
 *   # then a dev server on the same DATABASE_URL, and UX_PASSWORD=test-admin npm run ux:capture
 *
 * It deletes the concerts, artists and other users that are there, so it runs only against
 * a tools/test-db.sh database (named concerts_test, on 127.0.0.1).
 */
import { PrismaClient } from '@prisma/client';

const url = new URL(process.env.DATABASE_URL ?? 'mysql://unset/');
if (url.hostname !== '127.0.0.1' || url.pathname !== '/concerts_test') {
  console.error('ux:seed only runs against a throwaway database: eval "$(tools/test-db.sh up)" first.');
  process.exit(1);
}

const prisma = new PrismaClient();
const now = Math.floor(Date.now() / 1000);
const DAY = 86400;
const today = Math.floor(now / DAY) * DAY;
const at = { createdAt: now, updatedAt: now };

const CITIES = [
  ['Berlin', 'de', 'Germany', 52.52, 13.405, ['SO36', 'Columbiahalle', 'Astra Kulturhaus']],
  ['Köln', 'de', 'Germany', 50.9375, 6.9603, ['Carlswerk Victoria', 'Live Music Hall']],
  ['Paris', 'fr', 'France', 48.8566, 2.3522, ["L'Olympia", 'La Machine du Moulin Rouge']],
  ['Lyon', 'fr', 'France', 45.764, 4.8357, ['Le Transbordeur']],
  ['İstanbul', 'tr', 'Turkey', 41.0082, 28.9784, ['Zorlu PSM', 'KüçükÇiftlik Park']],
  ['Тбилиси', 'ge', 'Georgia', 41.7151, 44.8271, ['Мтквари Арена']],
  ['Łódź', 'pl', 'Poland', 51.7592, 19.456, ['Magnetofon', 'Atlas Arena']],
] as const;

const ARTISTS = [
  'Архитекторы Тишины', 'Þungur Hnífur', 'Żelazna Ćma', 'Ashen Meridian', 'Øde Skog', 'Glass Cathedral',
  'Çelik Rüya', 'Hollow Parade', 'Северный Предел', 'Nightjar Choir', 'Paper Leviathan', 'Rust & Honey',
];
const TOURS = ['Winter Chapter', 'Ten Years of Noise', 'Европейский тур', 'Long Way Down Tour', 'Lichtermeer Festival'];

async function main() {
  const admin = await prisma.user.findFirstOrThrow({ where: { role: 'ADMIN' }, orderBy: { id: 'asc' } });

  await prisma.userConcert.deleteMany();
  await prisma.concert.deleteMany();
  await prisma.userArtist.deleteMany();
  await prisma.artist.deleteMany();
  await prisma.user.deleteMany({ where: { id: { not: admin.id } } });
  await prisma.notification.deleteMany();
  await prisma.userActiveCountry.deleteMany();

  const countries = new Map<string, number>();
  const cities = [];
  for (const [city, code, name, latitude, longitude, venues] of CITIES) {
    const country = await prisma.country.upsert({ where: { code }, update: {}, create: { code, name, active: true, ...at } });
    if (!countries.has(code)) {
      countries.set(code, country.id);
      await prisma.userActiveCountry.create({ data: { userId: admin.id, countryId: country.id, ...at } });
    }
    const norm = await prisma.cityNormalized.upsert({
      where: { normalizedCity_countryId: { normalizedCity: city.toLowerCase(), countryId: country.id } },
      update: {},
      create: { normalizedCity: city.toLowerCase(), countryId: country.id, ...at },
    });
    const mapping =
      (await prisma.cityMapping.findFirst({ where: { originalCity: city, countryId: country.id } })) ??
      (await prisma.cityMapping.create({
        data: { originalCity: city, countryId: country.id, cityNormalizedId: norm.id, latitude, longitude, source: 'manual', ...at },
      }));
    cities.push({ cityMappingId: mapping.id, countryId: country.id, venues });
  }

  const artists = [];
  for (const [i, name] of ARTISTS.entries()) {
    const artist = await prisma.artist.create({ data: { name, ...at } });
    artists.push(artist);
    // The last three aren't followed: support acts.
    if (i < ARTISTS.length - 3) {
      await prisma.userArtist.create({ data: { userId: admin.id, artistId: artist.id, playcount: 640 - i * 61, recent: i % 2 === 0, ...at } });
    }
  }

  const friends = [];
  for (const username of ['mira', 'Олег', 'jonas']) {
    friends.push(await prisma.user.create({ data: { username, hashedPassword: 'cannot-sign-in', role: 'USER', ...at } }));
  }

  for (let i = 0; i < 32; i++) {
    const place = cities[(i * 3) % cities.length];
    const main = artists[i % (ARTISTS.length - 3)];
    const tour = TOURS[i % TOURS.length];
    const festival = tour.endsWith('Festival');
    const support = festival ? artists.filter((a) => a.id !== main.id) : [artists[ARTISTS.length - 1 - (i % 3)]];
    const start = today + (3 + i * 5) * DAY;
    const concert = await prisma.concert.create({
      data: {
        eventName: festival ? tour : `${main.name} - ${tour}`,
        eventUrl: `https://example.com/demo-${i}.html`,
        dateStart: start,
        dateEnd: festival ? start + 2 * DAY : start,
        venue: place.venues[i % place.venues.length],
        cityMappingId: place.cityMappingId,
        countryId: place.countryId,
        performers: JSON.stringify([main, ...support].map((a) => a.name)),
        ticketLinks: JSON.stringify(i % 4 ? [{ vendor: 'Tickets', url: `https://example.com/tickets-${i}`, price: `${28 + i} EUR` }] : []),
        ...at,
        artists: { create: [main, ...support].map((a, n) => ({ artistId: a.id, isPrimary: n === 0, ...at })) },
      },
    });
    if (i % 6 === 1) await prisma.userConcert.create({ data: { userId: admin.id, concertId: concert.id, interested: true, ...at } });
    if (i % 5 === 2) await prisma.userConcert.create({ data: { userId: friends[i % 2].id, concertId: concert.id, interested: true, ...at } });
  }

  const [mira, oleg, jonas] = friends;
  await prisma.friendship.createMany({
    data: [
      { userId: admin.id, friendId: mira.id, status: 'ACCEPTED', ...at },
      { userId: oleg.id, friendId: admin.id, status: 'ACCEPTED', ...at },
      { userId: jonas.id, friendId: admin.id, status: 'PENDING', ...at },
    ],
  });
  await prisma.notification.createMany({
    data: [
      { userId: admin.id, type: 'FRIEND_REQUEST', fromUserId: jonas.id, message: 'jonas sent you a friend request', createdAt: now - 600 },
      { userId: admin.id, type: 'FRIEND_ACCEPTED', fromUserId: mira.id, message: 'mira accepted your friend request', read: true, createdAt: now - 3 * DAY },
    ],
  });
  console.log(`Demo data ready: ${ARTISTS.length} artists, 32 concerts, ${friends.length} friends.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
