/**
 * Made-up concerts for the UI tests (ui-tests/), for `npm run ux:capture` and for
 * clicking through the app locally: bands, tours, festivals, friends, flights.
 * Nothing here is real, so screenshots of it can go into a public PR.
 *
 *   eval "$(tools/test-db.sh up)"
 *   cd concert-tracker && npm run ux:seed && npm run dev
 *   UX_BASE_URL=http://localhost:3000 UX_PASSWORD=test-admin npm run ux:capture
 *
 * It WIPES the concerts, artists and follows it finds, so it only runs against
 * a database whose name ends in `_test`. Dates are relative to today; the rest
 * is the same on every run.
 */
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { tripKey } from '../lib/flights/rules';

const dbName = new URL(process.env.DATABASE_URL ?? 'mysql://none/none').pathname.slice(1);
if (!dbName.endsWith('_test')) {
  console.error(`ux:seed wipes data, so it needs a database named *_test (got "${dbName}"). See tools/test-db.sh.`);
  process.exit(1);
}

const prisma = new PrismaClient();
const DAY = 86400;
const now = Math.floor(Date.now() / 1000);
const today = Math.floor(now / DAY) * DAY;
const stamps = { createdAt: now - 40 * DAY, updatedAt: now - 40 * DAY };
/** Nobody has to ask MusicBrainz who a made-up artist is. */
const lookedUp = { mbidCheckedAt: now, spotifyCheckedAt: now, imageCheckedAt: now };

const COUNTRIES: Record<string, string> = {
  de: 'Germany', fr: 'France', at: 'Austria', cz: 'Czech Republic', pl: 'Poland', nl: 'Netherlands',
  tr: 'Turkey', gr: 'Greece', bg: 'Bulgaria', ro: 'Romania', am: 'Armenia', ge: 'Georgia',
};

/** city → [country, latitude, longitude, venue]; Graz has no coordinates on purpose. */
const CITIES: Record<string, [string, number | null, number | null, string]> = {
  Berlin: ['de', 52.52, 13.405, 'Kesselhalle'],
  Hamburg: ['de', 53.5511, 9.9937, 'Speicher 9'],
  Köln: ['de', 50.9375, 6.9603, 'Gleisdreieck Club'],
  München: ['de', 48.1351, 11.582, 'Backstein Halle'],
  Paris: ['fr', 48.8566, 2.3522, 'La Verrière'],
  Lyon: ['fr', 45.764, 4.8357, 'Le Hangar 21'],
  Toulouse: ['fr', 43.6047, 1.4442, 'La Rotonde'],
  Wien: ['at', 48.2082, 16.3738, 'Gasometer Nord'],
  Graz: ['at', null, null, 'Murwerk'],
  Praha: ['cz', 50.0755, 14.4378, 'Klub Podzemí'],
  Brno: ['cz', 49.1951, 16.6068, 'Hala Sever'], // no concerts: for tests of rides before work
  Warszawa: ['pl', 52.2297, 21.0122, 'Hala Wschodnia'],
  Kraków: ['pl', 50.0647, 19.945, 'Klub Kwadrat Dwa'],
  Amsterdam: ['nl', 52.3676, 4.9041, 'De Loods'],
  İstanbul: ['tr', 41.0082, 28.9784, 'Liman Sahne'],
  Athens: ['gr', 37.9838, 23.7275, 'Fournos Live'],
  Sofia: ['bg', 42.6977, 23.3219, 'Zala Sever'],
  Bucureşti: ['ro', 44.4268, 26.1025, 'Fabrica Veche'],
  Yerevan: ['am', 40.1792, 44.4991, 'Platform'],
  Tbilisi: ['ge', 41.7151, 44.8271, 'Mtkvari Hall'],
};

/** Who can be listened to on the page (#178). The IDs are made up, as tests/fake-spotify.ts does: the UI tests answer for Spotify's player. */
const SPOTIFY = ['Ashen Meridian', 'Iron Lullaby', 'Black Orchard'];
/** Followed artists with their playcounts; the ones at 0 only support. */
const ARTISTS: Record<string, number> = {
  'Ashen Meridian': 1840, 'Glass Cathedral': 1210, 'Vow of Salt': 960, 'Northlane Ghosts': 720,
  'Ember Protocol': 655, 'The Quiet Machinery': 540, 'Saint Voltage': 410, 'Pale Harbour': 330,
  'Ruin & Reverie': 260, 'Hollow Kin': 180, 'Lanterns at Sea': 120, 'Iron Lullaby': 75,
  'Copper Teeth': 0, 'Moth Parade': 0, 'Second Winter': 0, 'Black Orchard': 0,
  'Fever Atlas': 0, 'Static Choir': 0, 'Drowned Oak': 0, 'Kilometre Zero': 0,
};

interface Tour {
  name: string;
  acts: string[];
  /** [days from today, city, lowest price in EUR or 0] */
  dates: [number, string, number][];
  /** Days a festival lasts. */
  days?: number;
  /** Added after the seeded "last visit". */
  fresh?: boolean | string[];
}

const TOURS: Tour[] = [
  {
    name: 'Ashen Meridian - Hollow Sun Tour', acts: ['Ashen Meridian', 'Vow of Salt', 'Copper Teeth'],
    dates: [[44, 'Hamburg', 42], [45, 'Berlin', 44.5], [47, 'Warszawa', 38], [48, 'Kraków', 36], [50, 'Praha', 35], [51, 'Wien', 41], [53, 'München', 45], [55, 'Lyon', 39], [56, 'Paris', 48.9], [59, 'Köln', 43], [60, 'Amsterdam', 46]],
  },
  {
    name: 'Glass Cathedral - European Tour', acts: ['Glass Cathedral', 'Hollow Kin'],
    dates: [[12, 'İstanbul', 28], [14, 'Sofia', 25], [15, 'Bucureşti', 26], [17, 'Athens', 30], [21, 'Wien', 34], [22, 'Praha', 32]],
    fresh: ['Athens'],
  },
  {
    name: 'Saint Voltage - Tour', acts: ['Saint Voltage'],
    dates: [[6, 'Berlin', 29], [8, 'Paris', 31], [9, 'Toulouse', 27], [11, 'Lyon', 27]],
  },
  {
    name: 'Black Orchard - Songs for the Last Train', acts: ['Black Orchard', 'Pale Harbour', 'Iron Lullaby'],
    dates: [[88, 'Köln', 33], [89, 'Hamburg', 33], [91, 'Berlin', 34], [93, 'Praha', 30], [94, 'Graz', 31]],
  },
  {
    name: 'Ember Protocol - Signal Lost', acts: ['Ember Protocol', 'Northlane Ghosts', 'Static Choir'],
    dates: [[70, 'Tbilisi', 22], [73, 'Yerevan', 20], [76, 'İstanbul', 26], [79, 'Athens', 29]],
    fresh: true,
  },
  { name: 'The Quiet Machinery - Ten Years of Dust', acts: ['The Quiet Machinery', 'Lanterns at Sea'], dates: [[120, 'Paris', 52], [122, 'Amsterdam', 49], [124, 'Berlin', 47]] },
  { name: 'Ruin & Reverie', acts: ['Ruin & Reverie', 'Drowned Oak'], dates: [[27, 'Warszawa', 0]] },
  { name: 'Hollow Kin', acts: ['Hollow Kin'], dates: [[33, 'Tbilisi', 15]] },
  { name: 'Pale Harbour - Unplugged Evening', acts: ['Pale Harbour'], dates: [[3, 'München', 24]] },
  { name: 'Kilometre Zero', acts: ['Kilometre Zero', 'Iron Lullaby'], dates: [[38, 'Sofia', 18]], fresh: true },
  {
    name: 'Rust Valley Open Air 2027', days: 3, dates: [[196, 'Praha', 119]],
    acts: ['Glass Cathedral', 'Northlane Ghosts', 'Saint Voltage', 'Hollow Kin', 'Copper Teeth', 'Moth Parade', 'Second Winter', 'Fever Atlas', 'Static Choir', 'Drowned Oak'],
  },
  {
    name: 'Black Sea Noise Fest', days: 2, dates: [[171, 'İstanbul', 64]],
    acts: ['Vow of Salt', 'Ember Protocol', 'Lanterns at Sea', 'Moth Parade', 'Second Winter', 'Fever Atlas', 'Kilometre Zero', 'Black Orchard'],
  },
  { name: 'Northlane Ghosts - Coastline', acts: ['Northlane Ghosts'], dates: [[-9, 'Berlin', 30], [-7, 'Praha', 28]] },
  { name: 'Iron Lullaby', acts: ['Iron Lullaby'], dates: [[-30, 'Tbilisi', 12]] },
];

/** `artist @ city` → what admin / mira / jonas marked. */
const MARKS: Record<string, { admin?: Mark; mira?: Mark; jonas?: Mark; private?: string }> = {
  'Ashen Meridian @ Wien': { admin: 'GOING', mira: 'GOING' },
  'Ashen Meridian @ Berlin': { jonas: 'INTERESTED' },
  'Glass Cathedral @ İstanbul': { admin: 'INTERESTED', mira: 'INTERESTED', jonas: 'GOING' },
  'Glass Cathedral @ Athens': { mira: 'GOING', private: 'mira' },
  'Saint Voltage @ Paris': { admin: 'INTERESTED' },
  'Hollow Kin @ Tbilisi': { admin: 'GOING' },
  'The Quiet Machinery @ Amsterdam': { admin: 'INTERESTED' },
  'Ember Protocol @ Tbilisi': { mira: 'GOING' },
};
type Mark = 'INTERESTED' | 'GOING';

/** Vanished (#92): saved, not saved, with a tour name, and past. */
const GONE = ['Hollow Kin @ Tbilisi', 'Saint Voltage @ Lyon', 'Glass Cathedral @ Sofia', 'Northlane Ghosts @ Praha'];

/** Named by a second source (#345), the band's own page. How many of the two have dropped it since (#349). */
const ALSO_FOUND: Record<string, number> = { 'The Quiet Machinery @ Amsterdam': 0, 'Ruin & Reverie @ Warszawa': 1, 'Glass Cathedral @ Sofia': 2 };

/** `artist @ city` → what the flight searches from Lisbon found (#39); the rest shows the estimate. */
interface Offer {
  kind: 'live' | 'month';
  /** None: asked, and nothing was on sale. */
  to?: string;
  price?: number;
  /** Minutes there and back, and stops. */
  way?: [number, number, number];
  /** Days before the concert and after it; not `fits`: other days of the month. */
  days?: [number, number];
  /** Lands in the morning of the next day. */
  overnight?: boolean;
  fits?: boolean;
  airline?: string;
}
const FLIGHTS: Record<string, Offer[]> = {
  // On sale for the concert's days.
  'Ashen Meridian @ Wien': [{ kind: 'live', to: 'VIE', price: 146, way: [225, 252, 0], days: [1, 1], fits: true, airline: 'Example Air' }],
  'Glass Cathedral @ İstanbul': [{ kind: 'live', to: 'IST', price: 231, way: [265, 295, 0], days: [1, 1], overnight: true, fits: true, airline: 'Example Air' }],
  // Seen by others for the concert's days.
  'Ashen Meridian @ Berlin': [{ kind: 'month', to: 'BER', price: 141, way: [220, 235, 0], days: [1, 2], fits: true }],
  // On sale is only a dear one with a change; others found a better one a few days longer.
  'Ashen Meridian @ Hamburg': [
    { kind: 'live', to: 'HAM', price: 289, way: [520, 560, 1], days: [1, 1], fits: true, airline: 'Example Air' },
    { kind: 'month', to: 'HAM', price: 152, way: [215, 230, 0], days: [2, 3], fits: true },
  ],
  'The Quiet Machinery @ Paris': [{ kind: 'month', to: 'ORY', price: 74, way: [150, 155, 0], days: [1, 1], fits: true }],
  // Long and dear: the longest line a row can get.
  'Ashen Meridian @ Warszawa': [{ kind: 'month', to: 'WAW', price: 1240, way: [1030, 795, 2], days: [1, 2], fits: true }],
  // Nothing for the concert's days, a price for others.
  'Ashen Meridian @ Köln': [{ kind: 'live' }, { kind: 'month', to: 'CGN', price: 87, way: [180, 185, 0], days: [9, -5] }],
  // Nothing at all.
  'Saint Voltage @ Toulouse': [{ kind: 'live' }],
};

/**
 * A made-up poster as an inline SVG: next/image leaves `data:` URLs alone, so
 * nothing is fetched or resized. Concert.imageUrl holds 500 characters.
 */
function poster(name: string, i: number): string {
  const hue = (i * 67) % 360;
  const initials = name.split(' ').filter((w) => /^\w/.test(w)).slice(0, 3).map((w) => w[0]).join('');
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='256' height='320' viewBox='0 0 64 80'>` +
    `<path fill='hsl(${hue},55%,26%)' d='M0 0h64v80H0z'/><circle cx='${18 + ((i * 11) % 30)}' cy='28' r='20' fill='hsl(${(hue + 50) % 360},65%,50%)'/>` +
    `<text x='6' y='68' font-family='sans-serif' font-weight='800' font-size='20' fill='#fff'>${initials}</text></svg>`;
  return `data:image/svg+xml,${svg.replace(/%/g, '%25').replace(/#/g, '%23').replace(/</g, '%3C').replace(/>/g, '%3E')}`;
}

/** The headliner of a tour without a poster: their photo stands in for it (#352). The other such tour has nobody with one. */
const PHOTO = {
  of: 'Ember Protocol',
  url: `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='300' height='300' viewBox='0 0 30 30'><path fill='#7c4a2d' d='M0 0h30v30H0z'/><circle cx='10' cy='12' r='4' fill='#f3d9b1'/><circle cx='20' cy='12' r='4' fill='#f3d9b1'/><path fill='#1f2937' d='M3 30a7 11 0 0 1 14 0zM13 30a7 11 0 0 1 14 0z'/></svg>")}`,
};

async function user(username: string, password: string, role: 'ADMIN' | 'USER') {
  return prisma.user.upsert({
    where: { username },
    update: {},
    create: { username, role, hashedPassword: await bcrypt.hash(password, 10), createdAt: stamps.createdAt, updatedAt: stamps.updatedAt },
  });
}

async function main() {
  // Children first; users stay (the login must keep working).
  await prisma.notification.deleteMany();
  await prisma.userConcert.deleteMany();
  await prisma.artistConcert.deleteMany();
  await prisma.flightOffer.deleteMany();
  await prisma.concert.deleteMany();
  await prisma.userArtist.deleteMany();
  await prisma.artist.deleteMany();
  await prisma.userActiveCountry.deleteMany();
  await prisma.userSetting.deleteMany();
  await prisma.cityMapping.deleteMany();
  await prisma.cityNormalized.deleteMany();
  await prisma.friendship.deleteMany();
  // Round ones, for easy sums; MNT has none
  await prisma.exchangeRate.deleteMany();
  await prisma.exchangeRate.createMany({ data: Object.entries({ USD: 1.25, GBP: 0.8, GEL: 2.5, CZK: 25, PLN: 4 }).map(([currency, perEuro]) => ({ currency, perEuro, day: Math.floor(now / DAY) * DAY })) });

  const admin = await user('admin', 'test-admin', 'ADMIN');
  // The last visit was three days ago: what is `fresh` came after it and is new (#40).
  await prisma.user.update({ where: { id: admin.id }, data: { lastLoadAt: now - 3 * DAY, seenUntil: now - 20 * DAY } });
  // A home city, so rows show distances (#38). Delete the row to see the page without one.
  await prisma.userSetting.create({
    data: {
      userId: admin.id, key: 'HOME_CITY', value: JSON.stringify({ name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 }),
      valueType: 'json', ...stamps,
    },
  });
  const friends = { mira: await user('mira', 'mira', 'USER'), jonas: await user('jonas', 'jonas', 'USER') };
  for (const f of Object.values(friends)) {
    await prisma.friendship.create({ data: { userId: admin.id, friendId: f.id, status: 'ACCEPTED', ...stamps } });
  }
  // A request to answer and two notifications, so the menu's badges and lists have something in them.
  const oleg = await user('Олег', 'oleg', 'USER');
  await prisma.friendship.create({ data: { userId: oleg.id, friendId: admin.id, status: 'PENDING', ...stamps } });
  await prisma.notification.deleteMany();
  await prisma.notification.createMany({
    data: [
      { userId: admin.id, type: 'FRIEND_REQUEST', fromUserId: oleg.id, message: 'Олег sent you a friend request', createdAt: now - 600 },
      { userId: admin.id, type: 'FRIEND_ACCEPTED', fromUserId: friends.mira.id, message: 'mira accepted your friend request', read: true, createdAt: now - 3 * DAY },
    ],
  });

  const countryId = new Map<string, number>();
  for (const [code, name] of Object.entries(COUNTRIES)) {
    const c = await prisma.country.upsert({ where: { code }, update: {}, create: { code, name, ...stamps } });
    countryId.set(code, c.id);
    await prisma.userActiveCountry.create({ data: { userId: admin.id, countryId: c.id, ...stamps } });
  }

  const cityId = new Map<string, number>();
  for (const [city, [cc, latitude, longitude]] of Object.entries(CITIES)) {
    const normalizedCity = city.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const n = await prisma.cityNormalized.create({ data: { normalizedCity, countryId: countryId.get(cc)!, ...stamps } });
    const m = await prisma.cityMapping.create({
      data: { originalCity: city, countryId: countryId.get(cc)!, cityNormalizedId: n.id, latitude, longitude, source: 'geocoded', ...stamps },
    });
    cityId.set(city, m.id);
  }

  const artistId = new Map<string, number>();
  for (const [name, playcount] of Object.entries(ARTISTS)) {
    const spotifyId = SPOTIFY.includes(name) ? createHash('sha1').update(name).digest('hex').slice(0, 22) : null;
    const a = await prisma.artist.create({ data: { name, spotifyId, ...(name === PHOTO.of && { imageUrl: PHOTO.url, imageSource: 'fanart' }), ...lookedUp, ...stamps } });
    artistId.set(name, a.id);
    if (playcount) {
      await prisma.userArtist.create({
        data: { userId: admin.id, artistId: a.id, playcount, playcount12month: Math.round(playcount / 3), recent: playcount > 500, ...stamps },
      });
    }
  }

  let n = 0;
  for (const [i, t] of TOURS.entries()) {
    const imageUrl = i % 5 === 4 ? null : poster(t.days ? t.name : t.acts[0], i);
    for (const [offset, city, price] of t.dates) {
      n++;
      const [cc, , , venue] = CITIES[city];
      const dateStart = today + offset * DAY;
      const isFresh = Array.isArray(t.fresh) ? t.fresh.includes(city) : !!t.fresh;
      const eventUrl = `https://example.com/concert_-_${i}-${100000 + n}.html`;
      const gone = GONE.includes(`${t.acts[0]} @ ${city}`);
      const tickets = price
        ? [
            { url: `https://tickets.example.com/${n}`, vendor: 'Ticketladen', price: `${price} EUR` },
            { url: `https://box.example.com/${n}`, vendor: 'Box Office', price: `${price + 4.5} EUR` },
          ]
        : [];
      const concert = await prisma.concert.create({
        data: {
          eventName: t.name, eventUrl, dateStart, dateEnd: dateStart + ((t.days ?? 1) - 1) * DAY, venue,
          cityMappingId: cityId.get(city)!, countryId: countryId.get(cc)!, imageUrl,
          performers: JSON.stringify(t.acts), ticketLinks: JSON.stringify(tickets),
          organizer: 'Example Concerts', createdAt: now - (isFresh ? 1 : 30) * DAY, updatedAt: now - DAY,
          delistedAt: gone ? now - DAY : null,
          artists: { create: t.acts.map((a, k) => ({ artistId: artistId.get(a)!, isPrimary: k === 0, ...stamps })) },
        },
      });
      const dropped = ALSO_FOUND[`${t.acts[0]} @ ${city}`];
      if (dropped !== undefined) {
        const tour = `https://www.${t.acts[0].toLowerCase().replace(/^the | &/g, '').replaceAll(' ', '-')}.example/tour`;
        for (const [i, [sourceId, page]] of [[`web:${artistId.get(t.acts[0])}:${dateStart}`, tour], [`cm:${100000 + n}`, eventUrl]].entries()) {
          await prisma.concertSource.create({ data: { sourceId, concertId: concert.id, eventUrl: page, leads: page === eventUrl, firstSeenAt: now - 3 * DAY, lastSeenAt: now - 2 * DAY, goneAt: i < dropped ? now - DAY : null } });
        }
      } else if (gone) {
        await prisma.concertSource.create({ data: { sourceId: `cm:${100000 + n}`, concertId: concert.id, eventUrl, leads: true, firstSeenAt: now - 30 * DAY, lastSeenAt: now - 2 * DAY, goneAt: now - DAY } });
      }
      for (const o of (!t.days && FLIGHTS[`${t.acts[0]} @ ${city}`]) || []) {
        await prisma.flightOffer.create({
          data: {
            concertId: concert.id, origin: 'LIS', kind: o.kind, tripKey: tripKey(concert), nextAt: now + 30 * DAY, checkedAt: now,
            destination: o.to, price: o.price, outMinutes: o.way?.[0], backMinutes: o.way?.[1], outStops: o.way?.[2], backStops: o.way?.[2],
            outDay: o.days && dateStart - o.days[0] * DAY, firstNight: o.days && dateStart - (o.days[0] - Number(o.overnight ?? 0)) * DAY, backDay: o.days && concert.dateEnd + o.days[1] * DAY,
            fits: o.fits ?? false, airline: o.airline, pricedAt: o.price ? now - (o.kind === 'live' ? 0 : 2 * DAY) : null,
          },
        });
      }
      const marks = MARKS[`${t.acts[0]} @ ${city}`];
      if (!marks || t.days) continue;
      for (const [name, id] of [['admin', admin.id], ['mira', friends.mira.id], ['jonas', friends.jonas.id]] as const) {
        const mark = marks[name];
        if (!mark) continue;
        await prisma.userConcert.create({
          data: { userId: id, concertId: concert.id, status: mark, isPrivate: marks.private === name, notes: name === 'admin' && mark === 'GOING' ? 'Flight booked, staying at the old town.' : null, ...stamps },
        });
        if (gone) {
          await prisma.notification.create({
            data: { userId: id, concertId: concert.id, type: 'CONCERT_GONE', createdAt: now - DAY, message: `No longer listed: ${t.name}, ${city}. It may be cancelled or moved: check with the venue or ticket shop before you book or travel.` },
          });
        }
      }
    }
  }

  // A list longer than the page starts with (#12): 75 tours of two dates. Nobody follows these bands but long-list.spec.ts.
  const cities = Object.keys(CITIES);
  const roads = Array.from({ length: 75 }, (_, i) => `Long Road ${String(i + 1).padStart(2, '0')}`);
  await prisma.artist.createMany({ data: roads.map((name) => ({ name, ...lookedUp, ...stamps })) });
  const bands = await prisma.artist.findMany({ where: { name: { in: roads } }, orderBy: { name: 'asc' } });
  await prisma.concert.createMany({
    data: Array.from({ length: 150 }, (_, i) => {
      const city = cities[i % cities.length];
      const dateStart = today + (3 + i * 2) * DAY;
      return {
        eventName: 'Two Nights Out', eventUrl: `https://example.com/road_-_${i}-${200000 + i}.html`, dateStart, dateEnd: dateStart, venue: CITIES[city][3],
        cityMappingId: cityId.get(city)!, countryId: countryId.get(CITIES[city][0])!, performers: JSON.stringify([bands[i % 75].name]), ticketLinks: '[]',
        createdAt: now - 30 * DAY, updatedAt: now - DAY,
      };
    }),
  });
  const nights = await prisma.concert.findMany({ where: { eventName: 'Two Nights Out' }, orderBy: { dateStart: 'asc' }, select: { id: true } });
  await prisma.artistConcert.createMany({ data: nights.map(({ id }, i) => ({ concertId: id, artistId: bands[i % 75].id, isPrimary: true, ...stamps })) });

  console.log(`seeded ${n + nights.length} concerts, ${Object.keys(ARTISTS).length + bands.length} artists into ${dbName}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
