/**
 * A user's backup (#326): out of one database and into an empty one it is the same file again. And what an
 * import does where something is already: the newer wins, nothing goes, the second time changes nothing.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/backup.test.ts
 */
import './require-test-db';
import { exportBackup } from '@/lib/backup/export';
import { APP, readBackup, VERSION, type Backup, type BackupConcert } from '@/lib/backup/format';
import { importBackup, type Outcome } from '@/lib/backup/import';
import { concertDayKey, DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { getHome } from '@/lib/homeCity';
import { writeRecord } from '@/lib/ingest/concert';
import { saidBy, storeSaid } from '@/lib/ingest/said';
import { tellEverybody } from '@/lib/newsDigest';
import { prisma } from '@/lib/prisma';
import { finishHistory, storePart } from '@/lib/spotify/history';
import { remindEverybody } from '@/lib/trips/reminders';
import { changePlan, changeTells } from '@/lib/trips/saved';
import { readStays, storeStays } from '@/lib/trips/stays';
import { readTickets, storeTickets } from '@/lib/trips/tickets';
import { visaTold } from '@/lib/trips/tell';
import { getVisas, setVisas } from '@/lib/trips/visaSettings';
import { sourceIdFromUrl } from '@/lib/sameShow';

process.env.AUTH_SECRET = 'backup-test';
process.env.INGEST_WORKER_ENABLED = 'false'; // the import gives the ingest its turn: no page is to be written here
const P = '__test_backup_';
const now = Math.floor(Date.now() / 1000);
const today = serverToday(now);
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

/** Two files; when they differ, only where. */
const eqFile = (actual: Backup, expected: Backup, msg: string) =>
  eq(Object.fromEntries((Object.keys(expected) as (keyof Backup)[]).filter((k) => JSON.stringify(actual[k]) !== JSON.stringify(expected[k])).map((k) => [k, actual[k]])), {}, msg);

const day = (n: number) => concertDayKey(today + n * DAY);
const url = (n: number, name = 'Show') => `https://en.concerts-metal.com/concert_-_${name}-${990_000_000 + n}.html`;
const listing = (n: number, days: number, performers: string[], more: Partial<BackupConcert['listing']> = {}): BackupConcert['listing'] => ({
  event_url: url(n), event_name: `${P}Tour ${n}`, date_start: day(days), date_end: day(days), venue: `Hall ${n}`, city: `${P}Lisbon`, country: 'pt', postal_code: '1000-001',
  performers: performers.map((name) => P + name), image_url: 'https://www.concerts-metal.com/images/flyers/1.jpg', organizer: 'Somebody', organizer_url: 'https://www.example.com/',
  ticket_links: [{ vendor: 'Shop', url: `lkt_${n}.html`, price: '45 EUR' }], ...more,
});
const store = async (record: BackupConcert['listing'], seenAt = now - DAY) => {
  await prisma.$transaction((tx) => writeRecord(tx, record, seenAt));
  return idOf(record.event_url);
};
const idOf = async (address: string) => (await prisma.concert.findFirst({ where: { OR: [{ eventUrl: address }, { sources: { some: { sourceId: sourceIdFromUrl(address) ?? '' } } }] } }))!.id;
const newUser = async (name: string) => (await prisma.user.create({ data: { username: P + name, hashedPassword: '', createdAt: now - 100 * DAY, updatedAt: now } })).id;
const artist = async (name: string, more: object = {}) => (await prisma.artist.upsert({ where: { name: P + name }, update: {}, create: { name: P + name, createdAt: now, updatedAt: now, ...more } })).id;

/** As if it had never been here. */
async function wipe() {
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.concert.deleteMany({ where: { OR: [{ eventName: { startsWith: P } }, { eventUrl: { contains: P } }] } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { cityMappings: { none: {} }, normalizedCity: { contains: 'test_backup' } } });
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
}

const read = (backup: Backup | object, at = now) => readBackup(JSON.stringify(backup), at);
const add = (userId: number, backup: Backup | object, how: { admin?: boolean; dry?: boolean; at?: number } = {}) =>
  importBackup(userId, read(backup, how.at), { admin: how.admin ?? false, dry: how.dry ?? false, now: how.at ?? now });
/** What there is to say of it. */
const short = (o: Outcome) => ({
  settings: o.settings.length, countries: o.countries, artists: [o.artists.added, o.artists.changed], turnedDown: o.turnedDown, concerts: o.concerts,
  marks: [o.marks.added, o.marks.changed], trips: [o.trips.added, o.trips.changed], weeks: o.weeks, plays: o.plays, leftOut: o.leftOut.concerts.length,
});
const NOTHING = { settings: 0, countries: 0, artists: [0, 0], turnedDown: 0, concerts: 0, marks: [0, 0], trips: [0, 0], weeks: 0, plays: 0, leftOut: 0 };
const empty = (more: Partial<Backup> = {}): Backup => ({
  app: APP, version: VERSION, madeAt: now, settings: {}, countries: [], artists: [], marks: [], trips: [], weeks: [], plays: { files: [], tracks: [], at: [], track: [] }, concerts: [], ...more,
});
const from = (record: BackupConcert['listing'], more: Partial<BackupConcert> = {}): BackupConcert =>
  ({ name: record.event_url, listing: record, seenAt: now - DAY, goneAt: null, sources: [{ url: record.event_url, said: null, since: null, seenAt: more.seenAt ?? now - DAY, goneAt: null, artist: null, pages: [] }], ...more });
const mark = (concert: string, more: Partial<Backup['marks'][number]> = {}): Backup['marks'][number] => ({ concert, status: 'GOING', notes: null, private: false, createdAt: now - 50 * DAY, updatedAt: now - 50 * DAY, ...more });

const ALL = { visa: true, gone: true, near: true, price: true };
const NEWS = { bell: false, telegram: true, others: 'some', countries: ['de'], km: 500 };

/** A flight there, and a train from the city of one concert to that of another, on their days. */
/** What was paid for housing there: in złoty, and once more in the money of the country. */
async function slept(id: number): Promise<string> {
  const { cityMapping } = await prisma.concert.findUniqueOrThrow({ where: { id }, include: { cityMapping: true } });
  return storeStays([
    { city: cityMapping.cityNormalizedId, from: today + 29 * DAY, to: today + 31 * DAY, price: { amount: 380.5, currency: 'PLN' } },
    { city: cityMapping.cityNormalizedId, from: today + 31 * DAY, to: today + 35 * DAY, price: { amount: 210, currency: 'EUR' } },
  ])!;
}
async function chosen(first: number, second: number): Promise<string> {
  const [a, b] = await Promise.all([first, second].map(async (id) => (await prisma.concert.findUniqueOrThrow({ where: { id }, include: { cityMapping: true } })).cityMapping.cityNormalizedId));
  const leg = { leaves: '12:10', arrives: '16:40', nights: 0, minutes: 210, changes: 0, from: 'LIS', to: 'VIE', lines: ['TP 1'] };
  const ticket = { euros: 90, name: 'TAP', link: 'https://example.org/' };
  return storeTickets([
    { ...ticket, by: 'air', legs: [{ start: 'home', end: a, day: today + 29 * DAY, ...leg }, { start: b, end: 'home', day: today + 35 * DAY, ...leg }] },
    ...(a === b ? [] : [{ ...ticket, by: 'land' as const, legs: [{ start: a, end: b, day: today + 31 * DAY, ...leg }] }]),
  ])!;
}

/** A user with something of everything. */
async function fill(): Promise<number> {
  const me = await newUser('one');
  const ids = [
    await store(listing(1, 30, ['Alder', 'Birch'])), await store(listing(2, 33, ['Cedar'], { venue: null, date_end: day(34), image_url: null, organizer: null, organizer_url: null, postal_code: null, ticket_links: [] })),
    await store(listing(3, -200, ['Älder & "Söhne" 🤘'], { city: `${P}Köln`, country: 'de' }), now - 220 * DAY), await store(listing(4, 60, ['Dogwood'])), await store(listing(5, 61, ['Elm'])),
    await store(listing(6, 90, ['Fir'])),
  ];
  await prisma.concertSource.create({ data: {
    sourceId: sourceIdFromUrl(url(11))!, concertId: ids[0], eventUrl: url(11), firstSeenAt: now - 40 * DAY, lastSeenAt: now - 9 * DAY, goneAt: now - 8 * DAY,
    said: storeSaid(saidBy(listing(11, 30, ['Alder'], { venue: 'TBA' })), { city: `${P}Lissabon`, country: 'Portugal' }),
  } });
  await prisma.concert.update({ where: { id: ids[3] }, data: { delistedAt: now - 3 * DAY, sources: { updateMany: { where: {}, data: { lastSeenAt: now - 5 * DAY, listedAt: now - 4 * DAY, goneAt: now - 3 * DAY } } } } });
  const at = (days: number) => ({ createdAt: now - days * DAY - 5, updatedAt: now - days * DAY });
  await prisma.userConcert.createMany({ data: [
    { userId: me, concertId: ids[0], status: 'GOING', notes: 'Hotel "Sol"\nzwei Nächte 🎸', isPrivate: true, ...at(10) },
    { userId: me, concertId: ids[1], status: 'INTERESTED', ...at(11) },
    { userId: me, concertId: ids[2], status: 'GOING', notes: 'It was great', ...at(210) },
    { userId: me, concertId: ids[3], status: 'NONE', ...at(12) },
    { userId: me, concertId: ids[5], status: 'INTERESTED', ...at(13) },
  ] });
  const [alder, birch, cedar, gone, no] = [
    await artist('Alder'), await artist('Birch'), await artist('Cedar'), await artist('Gone'), await artist('No'),
  ];
  await prisma.artist.update({ where: { id: alder }, data: { mbid: '11111111-2222-4333-8444-555555555555', mbidSource: 'musicbrainz' } });
  // Stands in on the page for the poster that the second concert has none of (lib/standIn.ts)
  await prisma.artist.update({ where: { id: cedar }, data: { imageUrl: 'https://i.scdn.co/image/STANDIN', imageSource: 'spotify' } });
  await prisma.userArtist.createMany({ data: [
    { userId: me, artistId: alder, favorite: true, playcount: 120, playcount12month: 7, playcountAt: now - 90 * DAY, ...at(300) },
    { userId: me, artistId: birch, viaSpotify: true, ...at(20) },
    { userId: me, artistId: cedar, playcount: 3, playcount12month: 0, playcountAt: null, ...at(400) },
  ] });
  await prisma.unfollowedPlays.create({ data: { userId: me, artistId: gone, playcount: 44, playcount12month: 1, playcountAt: now - 95 * DAY } });
  await prisma.artistHint.createMany({ data: [{ userId: me, artistId: no, dismissed: true, createdAt: now }, { userId: me, artistId: gone, dismissed: false, createdAt: now }] });
  for (const code of ['pt', 'de']) {
    const country = await prisma.country.findUniqueOrThrow({ where: { code } });
    await prisma.userActiveCountry.create({ data: { userId: me, countryId: country.id, createdAt: now } });
  }
  const lisbon = { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 };
  const settings: [string, string, string][] = [
    ['HOME_CITY', JSON.stringify(lisbon), 'json'], ['NEAR_HOURS', '4', 'int'], ['DEPARTURE_AIRPORTS', '["LIS"]', 'json'],
    ['MAP_PRIVACY_GLOBAL', 'true', 'bool'], ['SETUP', 'city', 'string'], ['NEWS_RULES', JSON.stringify(NEWS), 'json'],
  ];
  await prisma.userSetting.createMany({ data: settings.map(([key, value, valueType], i) => ({ userId: me, key, value, valueType, ...at(40 + i) })) });
  await setVisas(me, { passport: 'pt', own: { us: { say: 'have', until: today + 300 * DAY, weeks: null } } });
  await prisma.trip.create({ data: { userId: me, name: 'Wien 🎻', notes: 'Zug', dayOut: today + 29 * DAY, dayBack: today + 35 * DAY, ...at(9), tickets: await chosen(ids[0], ids[1]), stays: await slept(ids[0]), remindNear: false, shown: true, groupId: 1, concerts: { create: [{ concertId: ids[0], must: true }, { concertId: ids[1], must: false }] }, told: { create: [{ what: `seen:${ids[3]}`, at: now }, { what: `near:${ids[4]}`, at: now }, { what: visaTold(14, today + 5 * DAY), at: now, day: today + 5 * DAY }] } } });
  await prisma.trip.create({ data: { userId: me, name: 'Nothing left', dayOut: today + 2 * DAY, dayBack: today + 3 * DAY, ...at(9) } });
  await prisma.trip.create({ data: { userId: me, name: 'Deleted', dayOut: today + 2 * DAY, dayBack: today + 3 * DAY, ...at(8), deletedAt: now } });
  await prisma.turnedDownWeek.create({ data: { userId: me, dayBack: today + 62 * DAY, concertIds: JSON.stringify([ids[3], ids[4]]), createdAt: now } });
  await storePart(me, { from: now - 80 * DAY, to: now - 60 * DAY, artists: [`${P}Alder`, `${P}Birch`], artistIds: ['a'.repeat(22), null], plays: [[now - 80 * DAY, 0, 't'.repeat(22)], [now - 70 * DAY, 1, 'local'], [now - 60 * DAY, 0, 'u'.repeat(22)]] });
  await prisma.spotifyPlay.createMany({ data: [1, 2].map((n) => ({ userId: me, playedAt: now - n * DAY, trackId: 't'.repeat(22), artistName: `${P}Alder`, artistId: 'a'.repeat(22), source: 'api' })) });
  // By the clock, which goes on while the test runs, and nothing in a file is later than the file
  await prisma.userSetting.updateMany({ where: { userId: me, key: 'TRIP_VISAS' }, data: { updatedAt: now - DAY } });
  await prisma.concert.update({ where: { id: ids[5] }, data: { updatedAt: now - DAY } });
  // Nothing of these may be in it
  await prisma.identity.create({ data: { userId: me, provider: 'google', subject: `${P}SECRET`, name: 'SECRET', createdAt: now } });
  await prisma.telegramChat.create({ data: { userId: me, chatId: '4711004711', createdAt: now, updatedAt: now } });
  return me;
}

async function roundTrip() {
  console.log('Into an empty database and out again:');
  const me = await fill();
  const file = await exportBackup(me, now);
  const text = JSON.stringify(file);
  eq([file.marks.length, file.artists.length, file.trips.length, file.weeks.length, file.plays.at.length, file.concerts.length, Object.keys(file.settings).length], [5, 5, 2, 1, 5, 6, 6], 'something of everything is in it');
  eq(['SECRET', '4711004711', 'SETUP', 'hashedPassword', 'Deleted'].filter((word) => text.includes(word)), [], 'no way to sign in, no connection, nothing deleted');
  eq([text.includes('STANDIN'), file.concerts.filter((c) => c.listing.image_url === null).length], [false, 1], 'nor a photo as the poster of a concert that has none');
  eq(read(file).unreadable, 0, 'and all of it can be read');
  await wipe();

  const you = await newUser('two');
  const [dry, before] = [await add(you, file, { admin: true, dry: true }), await exportBackup(you, now)];
  eq([before.marks.length, before.artists.length, before.settings, await prisma.concert.count({ where: { eventName: { startsWith: P } } })], [0, 0, {}, 0], 'the preview writes nothing');
  const done = await add(you, file, { admin: true });
  eq(short(done), { settings: 6, countries: 2, artists: [3, 1], turnedDown: 1, concerts: 6, marks: [4, 0], trips: [2, 0], weeks: 1, plays: 5, leftOut: 0 }, 'all of it is added');
  eq(await prisma.trip.count({ where: { userId: you, OR: [{ shown: true }, { groupId: { not: null } }] } }), 0, 'friends see no trip because of a file');
  eq(dry, done, 'as the preview said');
  eqFile(await exportBackup(you, now), file, 'and the file is the same');
  eq(short(await add(you, file, { admin: true })), NOTHING, 'a second time there is nothing to do');
  eqFile(await exportBackup(you, now), file, 'and nothing has changed');
  eq((await getVisas(you)) !== 'lost' && (await getHome(you)).departures.map((d) => d.code), ['LIS'], 'the app reads what was stored');

  const news = await prisma.userArtist.findFirstOrThrow({ where: { userId: you, artist: { name: `${P}Alder` } } });
  eq([news.playcount, news.extraPlays], [120, 4], "Spotify's plays since then are counted on top of the old numbers");
  await prisma.user.update({ where: { id: you }, data: { notifiedUntil: now - 5 * DAY } });
  const fan = await newUser('fan');
  await prisma.userArtist.create({ data: { userId: fan, artistId: news.artistId, createdAt: now - 50 * DAY, updatedAt: now - 50 * DAY } });
  await prisma.user.update({ where: { id: fan }, data: { notifiedUntil: now - 5 * DAY } });
  await tellEverybody(now + 60, '[test]');
  eq(await prisma.notification.count({ where: { userId: { in: [you, fan] } } }), 0, 'nobody is told of new concerts, a fan of that artist neither');
  await wipe();
}

async function withoutAdmin() {
  console.log('For a user who is no admin:');
  const me = await fill();
  const file = await exportBackup(me, now);
  await wipe();
  await store(listing(1, 30, ['Alder', 'Birch']));
  const you = await newUser('two');
  const done = await add(you, file);
  eq([done.concerts, await prisma.concert.count({ where: { eventName: { startsWith: P } } })], [0, 1], 'no concert is stored');
  eq([done.marks.added, done.leftOut.concerts.map((c) => c.name)], [1, ['3', '2', '4', '6'].map((n) => `${P}Tour ${n}`)], 'marks of the others are left out, and which ones is said, also of one they turned down for a trip');
  eq([done.trips.added, done.leftOut.weeks], [2, 1], 'a trip comes with the concerts that are there');
  const row = await prisma.userConcert.findFirstOrThrow({ where: { userId: you } });
  eq([row.isPrivate, row.status, row.updatedAt], [true, 'GOING', now - 10 * DAY], 'a private mark is private, and as old as it was');
  eq((await prisma.artist.findUniqueOrThrow({ where: { name: `${P}Gone` } })).mbid, null, "an artist is stored without the file's MBID: everybody gets them");
  eq(short(await add(you, file)), { ...NOTHING, leftOut: 4 }, 'a second time there is nothing to do');
  const all = await add(you, file, { admin: true });
  eq(short(all), { ...NOTHING, concerts: 5, marks: [3, 0], trips: [0, 1], weeks: 1 }, 'an admin completes it, the trip too');
  eq((await exportBackup(you, now)).trips, file.trips, 'which is whole then');
  await wipe();
}

async function twoStates() {
  console.log('Where something is already:');
  const me = await newUser('one');
  for (const n of [1, 2, 3, 4]) await store(listing(n, 30 + 10 * n, [`Band ${n}`]));
  const old = { createdAt: now - 50 * DAY, updatedAt: now - 20 * DAY };
  const put = async (n: number, data: object) => prisma.userConcert.create({ data: { userId: me, concertId: await idOf(url(n)), ...old, ...data } });
  await put(1, { status: 'INTERESTED', notes: 'mine', isPrivate: true });
  await put(2, { status: 'GOING', notes: 'mine' });
  await put(3, { status: 'GOING', notes: 'mine' });
  const file = empty({ concerts: [1, 2, 3, 4].map((n) => from(listing(n, 30 + 10 * n, [`Band ${n}`]))), marks: [
    mark(url(1), { updatedAt: now - DAY }), mark(url(2), { status: 'NONE', notes: 'older', private: true, updatedAt: now - 30 * DAY }), mark(url(3), { notes: 'theirs', updatedAt: now - DAY }),
  ] });
  const done = await add(me, file);
  const marks = async () => Promise.all([1, 2, 3].map(async (n) => { const m = await prisma.userConcert.findUniqueOrThrow({ where: { userId_concertId: { userId: me, concertId: await idOf(url(n)) } } }); return [m.status, m.notes, m.isPrivate]; }));
  eq(await marks(), [['GOING', 'mine', true], ['GOING', 'mine', true], ['GOING', 'theirs', false]], 'the newer mark wins; a note is never emptied, and a private mark stays private');
  eq(done.marks, { added: 0, changed: 3, notes: 1, hidden: 0 }, 'and it is said that a note is another one');
  eq(short(await add(me, file)), NOTHING, 'a second time there is nothing to do');

  const home = (name: string, code: string | null, changedAt: number, lat = 38.7, lon = -9.1) => ({ HOME_CITY: { value: { name, lat, lon }, changedAt }, ...(code && { DEPARTURE_AIRPORTS: { value: [code], changedAt } }) });
  const codes = async () => { const h = await getHome(me); return [h.home?.name ?? null, h.departuresSuggested ? null : h.departures.map((d) => d.code).join()]; };
  await add(me, empty({ settings: home('Lisbon', 'LIS', now - 20 * DAY) }));
  await add(me, empty({ settings: home('Porto', 'OPO', now - 30 * DAY, 41.1, -8.6) }));
  eq(await codes(), ['Lisbon', 'LIS'], 'an older home city changes nothing, its airports neither');
  await add(me, empty({ settings: home('Porto', null, now - 10 * DAY, 41.1, -8.6) }));
  eq(await codes(), ['Porto', null], 'a newer one takes the airports of the old one along');
  const rules = { ...JSON.parse('{}'), NEWS_RULES: { value: null, changedAt: now } };
  eq((await add(me, empty({ settings: { ...rules, NO_SUCH: { value: 1, changedAt: now } } }))).settings, [], 'what a setting may not be, or no setting at all, is left out');

  await prisma.userSetting.create({ data: { userId: me, key: 'MAP_PRIVACY_GLOBAL', value: 'false', valueType: 'bool', createdAt: now - 5 * DAY, updatedAt: now - 5 * DAY } });
  const rulesHere = async () => { const r = JSON.parse((await prisma.userSetting.findFirstOrThrow({ where: { userId: me, key: 'NEWS_RULES' } })).value); return [r.bell, r.telegram, r.others]; };
  const news = (changedAt: number, more: object) => empty({ settings: { NEWS_RULES: { value: { ...NEWS, telegram: false, ...more }, changedAt } } });
  await prisma.userSetting.create({ data: { userId: me, key: 'NEWS_RULES', value: JSON.stringify(NEWS), valueType: 'json', createdAt: now - 9 * DAY, updatedAt: now - 9 * DAY } });
  const sameNews = (await add(me, news(now - 8 * DAY, { bell: true }))).settings;
  eq([sameNews, await rulesHere()], [[], [false, true, 'some']], "a bell in the file that may stand for somebody's Telegram rings nothing where they have that");
  await add(me, news(now - 7 * DAY, { bell: true, others: 'none' }));
  eq(await rulesHere(), [false, true, 'none'], 'the rest of the rules is taken, and the chat here stays');
  await prisma.userSetting.updateMany({ where: { userId: me, key: 'NEWS_RULES' }, data: { value: JSON.stringify({ ...NEWS, bell: true, telegram: false }) } });
  await add(me, news(now - 6 * DAY, { bell: false }));
  eq(await rulesHere(), [false, false, 'some'], 'who wants no messages gets none');

  await setVisas(me, { passport: 'pt', own: {} });
  await prisma.userSetting.updateMany({ where: { userId: me, key: 'TRIP_VISAS' }, data: { value: 'sealed elsewhere' } });
  eq([(await add(me, empty({ settings: { TRIP_VISAS: { value: { passport: 'de', own: {} }, changedAt: now - 99 * DAY } } }))).settings, await getVisas(me)], [['TRIP_VISAS'], { passport: 'de', own: {} }], "visas this server can't read any more come back from an older file");

  const twice = empty({ countries: ['pt', 'prt', 'de', 'deu', 'zz'] });
  const [dry, real] = [await add(me, twice, { dry: true }), await add(me, twice)];
  eq([dry.countries, real.countries, real.leftOut.countries, (await add(me, twice)).countries], [2, 2, ['ZZ'], 0], 'a country in two spellings is one');

  const hidden = empty({ settings: { MAP_PRIVACY_GLOBAL: { value: true, changedAt: now - 9 * DAY } }, concerts: file.concerts, marks: [mark(url(4))] });
  eq((await add(me, hidden)).marks, { added: 1, changed: 0, notes: 0, hidden: 1 }, 'a mark that no friend saw there is private here');
  await prisma.userConcert.updateMany({ where: { userId: me, concertId: await idOf(url(4)) }, data: { status: 'NONE', isPrivate: false, updatedAt: now - 60 * DAY } });
  eq([(await add(me, hidden)).marks, (await prisma.userConcert.findFirstOrThrow({ where: { userId: me, concertId: await idOf(url(4)) } })).isPrivate], [{ added: 0, changed: 1, notes: 0, hidden: 1 }, true], 'also where they had taken one off, which no friend saw either');
  await add(me, empty({ settings: { MAP_PRIVACY_GLOBAL: { value: true, changedAt: now - DAY } } }));
  await add(me, empty({ settings: { MAP_PRIVACY_GLOBAL: { value: false, changedAt: now } } }));
  eq((await prisma.userSetting.findFirstOrThrow({ where: { userId: me, key: 'MAP_PRIVACY_GLOBAL' } })).value, 'true', 'what hides them from friends is switched on, and never off');

  const alder = await artist('Alder');
  await prisma.userArtist.create({ data: { userId: me, artistId: alder, favorite: true, playcount: 10, playcountAt: now - 30 * DAY, createdAt: now - 50 * DAY, updatedAt: now - 20 * DAY } });
  const said = (more: object) => empty({ artists: [{ name: `${P}ÁLDER`, mbid: null, follow: { favorite: false, viaSpotify: true, changedAt: now - 25 * DAY }, lastfm: { plays: 12, year: 1, at: now - 29 * DAY }, turnedDown: false, ...more }] });
  const follow = async () => { const f = await prisma.userArtist.findFirstOrThrow({ where: { userId: me, artistId: alder } }); return [f.favorite, f.viaSpotify, f.playcount, f.createdAt === now - 50 * DAY]; };
  eq([short(await add(me, said({}))).artists, await follow()], [[0, 1], [true, false, 12, true]], 'an artist in another spelling is the same one; the play counts read last are the ones');
  await add(me, said({ follow: { favorite: false, viaSpotify: true, changedAt: now - DAY }, lastfm: null }));
  eq(await follow(), [false, false, 12, true], 'a favorite no more, if that is newer');
  await wipe();
}

async function mergedAndTrips() {
  console.log('Concerts that were merged, and trips:');
  const me = await newUser('one');
  const kept = await store(listing(1, 30, ['Alder']));
  await prisma.concertSource.create({ data: { sourceId: sourceIdFromUrl(url(2))!, concertId: kept, eventUrl: url(2), lastSeenAt: now - DAY } });
  const [a, b] = [from(listing(1, 30, ['Alder'])), from(listing(2, 30, ['Alder']))];
  const file = empty({ concerts: [a, b], marks: [mark(url(1), { status: 'INTERESTED', notes: 'first', updatedAt: now - DAY }), mark(url(2), { notes: 'second', private: true })] });
  await add(me, file);
  const mine = await prisma.userConcert.findMany({ where: { userId: me } });
  eq(mine.map((m) => [m.concertId, m.status, m.notes, m.isPrivate]), [[kept, 'GOING', 'first\n\nsecond', true]], 'two that are one concert here become one mark, as when they are merged');
  eq(short(await add(me, file)), NOTHING, 'a second time there is nothing to do');

  const other = await store(listing(3, 32, ['Birch']));
  const trip = (more: Partial<Backup['trips'][number]> = {}): Backup => empty({ concerts: [a, from(listing(3, 32, ['Birch'])), from(listing(4, 33, ['Cedar']))], trips: [{
    name: 'Lisbon', notes: null, out: day(29), back: day(34), concerts: [{ concert: url(1), must: true }, { concert: url(4), must: false }], turnedDown: [], tells: ALL, visaTold: [], createdAt: now - 9 * DAY, updatedAt: now - 5 * DAY, ...more,
  }] });
  const trips = async () => (await prisma.trip.findMany({ where: { userId: me }, include: { concerts: { orderBy: { concertId: 'asc' } } }, orderBy: { id: 'asc' } })).map((t) => [t.name, t.notes, t.concerts.map((c) => c.concertId), t.version]);
  eq([(await add(me, trip())).leftOut.concerts.map((c) => c.name), await trips()], [[`${P}Tour 4`], [['Lisbon', null, [kept], 1]]], 'a trip without the concert nobody knows here');
  await prisma.trip.updateMany({ where: { userId: me }, data: { notes: 'Fly', updatedAt: now - 3 * DAY } });
  await prisma.tripConcert.create({ data: { tripId: (await prisma.trip.findFirstOrThrow({ where: { userId: me } })).id, concertId: other, must: false } });
  eq([short(await add(me, trip({ name: 'Old name' }))).trips, await trips()], [[0, 0], [['Lisbon', 'Fly', [kept, other], 1]]], 'changed here since: it stays');
  await prisma.trip.updateMany({ where: { userId: me }, data: { shown: true } });
  await add(me, trip({ name: 'New name', updatedAt: now - DAY }));
  eq((await prisma.trip.findFirstOrThrow({ where: { userId: me } })).shown, true, 'a trip they show here stays shown');
  eq(await trips(), [['New name', 'Fly', [kept, other], 2]], 'changed there since: its name, and no concert goes');

  const [{ id }] = await prisma.trip.findMany({ where: { userId: me } });
  const row = async () => {
    const t = await prisma.trip.findUniqueOrThrow({ where: { id }, include: { told: { orderBy: { what: 'asc' } }, concerts: { orderBy: { concertId: 'asc' } } } });
    return { off: [t.remindVisa, t.remindGone, t.remindNear, t.remindPrice].map((on, i) => (on ? '' : ['visa', 'gone', 'near', 'price'][i])).join(''), told: t.told.map((r) => r.what), known: t.concerts.map((c) => c.knownDay), newSince: t.newSince };
  };
  const shows = [today + 30 * DAY, today + 32 * DAY];
  await prisma.trip.update({ where: { id }, data: { newSince: 5 } });
  await prisma.tripConcert.update({ where: { tripId_concertId: { tripId: id, concertId: kept } }, data: { knownDay: shows[0] - DAY } }); // it has moved, and they are still to be told
  await prisma.tripConcert.update({ where: { tripId_concertId: { tripId: id, concertId: other } }, data: { knownDay: shows[1] } });
  const said = { name: 'New name', concerts: [{ concert: url(1), must: false }], turnedDown: [url(3)], visaTold: [{ days: 14, by: day(9) }] };
  await add(me, trip({ ...said, tells: { ...ALL, near: false }, updatedAt: now - 2 * DAY }));
  eq(await row(), { off: '', told: [visaTold(14, today + 9 * DAY)], known: [shows[0] - DAY, shows[1]], newSince: 5 }, 'an older file switches nothing off, a concert of the trip is none they turned down, and no message about a visa comes twice');
  await add(me, trip({ ...said, tells: { ...ALL, near: false }, updatedAt: now - DAY + 1 }));
  eq([(await row()).off, (await row()).known, (await row()).newSince], ['near', [shows[0] - DAY, shows[1]], 5], 'a newer one does, and what they are still to be told of a concert stays');
  await add(me, trip({ ...said, updatedAt: now - DAY + 2 }));
  eq([(await row()).off, (await row()).newSince], ['', now], 'on again: what came in between is no news');
  await prisma.tripConcert.deleteMany({ where: { tripId: id, concertId: other } });
  await add(me, trip({ ...said, updatedAt: now - DAY + 3 }));
  eq((await row()).told, [`seen:${other}`, visaTold(14, today + 9 * DAY)], 'one they turned down there is turned down here');
  await add(me, trip({ name: 'New name', concerts: [{ concert: url(3), must: false }], updatedAt: now - DAY + 4 }));
  eq([(await row()).told, (await row()).known], [[visaTold(14, today + 9 * DAY)], [shows[0] - DAY, shows[1]]], 'until it is in the trip');

  const vie = { city: `${P}Lisbon`, country: 'pt' };
  const flight = { by: 'air' as const, legs: [{ start: 'home' as const, end: vie, day: today + 29 * DAY, leaves: '12:10', arrives: '16:40', nights: 0, minutes: 210, changes: 0, from: 'LIS', to: 'VIE', lines: ['TP 1'] }], euros: 90, name: null, link: null };
  const nowhere = { ...flight, legs: [{ ...flight.legs[0], end: { city: `${P}Nowhere`, country: 'pt' } }] };
  const theirs = async () => readTickets((await prisma.trip.findUniqueOrThrow({ where: { id } })).tickets).map((t) => [t.legs[0].start, typeof t.legs[0].end, t.euros]);
  await add(me, trip({ name: 'New name', tickets: [flight, nowhere], updatedAt: now - DAY + 5 }));
  eq(await theirs(), [['home', 'number', 90]], 'a chosen flight comes with it, but not one to a city nobody knows here');
  await add(me, trip({ name: 'New name', tickets: [{ ...flight, euros: 10 }], updatedAt: now - 3 * DAY }));
  await add(me, trip({ name: 'New name', updatedAt: now - DAY + 6 }));
  eq(await theirs(), [['home', 'number', 90]], 'an older file doesn’t change it, and one without any takes nothing away');

  const stay = { city: vie, from: day(29), to: day(32), price: { amount: 380.5, currency: 'GEL' } };
  const paid = async () => readStays((await prisma.trip.findUniqueOrThrow({ where: { id } })).stays).map((s) => [typeof s.city, s.from - today, s.price.amount]);
  await add(me, trip({ name: 'New name', stays: [stay, { ...stay, city: nowhere.legs[0].end }], updatedAt: now - DAY + 7 }));
  await add(me, trip({ name: 'New name', updatedAt: now - DAY + 8 }));
  eq([await paid(), await theirs()], [[['number', 29 * DAY, 380.5]], [['home', 'number', 90]]], 'what was paid for housing comes the same way, and takes no flight away');

  const twins = trip();
  twins.trips = ['One', 'Two'].map((name) => ({ ...twins.trips[0], name, createdAt: now - 2 * DAY }));
  await add(me, twins);
  eq([(await trips()).length, short(await add(me, twins)).trips], [3, [0, 0]], 'two that were saved in one second are two');
  await wipe();
}

/** A band's tour page is the page of all its dates, and another server may have a show from elsewhere (#345). */
async function shows() {
  console.log('Which concert it is:');
  const me = await newUser('one');
  const tour = `https://band.example/${P}tour`;
  const dates: [number, string][] = [[30, 'Lisbon'], [30, 'Porto'], [31, 'Lisbon']];
  const alder = await artist('Alder');
  const ids: number[] = [];
  for (const [i, [days, city]] of dates.entries()) {
    ids.push(await store(listing(i + 1, days, ['Alder'], { city: P + city })));
  }
  for (const [i, id] of ids.entries()) {
    await prisma.concertSource.updateMany({ where: { concertId: id }, data: { sourceId: `web:${alder}:${day(dates[i][0])}${i === 1 ? ':2' : ''}`, eventUrl: tour } });
    await prisma.concert.update({ where: { id }, data: { eventUrl: tour } });
  }
  await prisma.userConcert.createMany({ data: ids.map((concertId, i) => ({ userId: me, concertId, status: 'GOING', notes: `no. ${i}`, createdAt: now - DAY, updatedAt: now - DAY })) });
  const file = await exportBackup(me, now);
  eq(file.concerts.map((c) => c.name), [`${day(30)} ${tour}`, `${day(30)} ${tour} 2`, `${day(31)} ${tour}`], 'each date of a tour page has a name of its own');
  const you = await newUser('two');
  const done = await add(you, file);
  const marks = async (userId: number) => (await prisma.userConcert.findMany({ where: { userId }, orderBy: { concertId: 'asc' } })).map((m) => [m.concertId, m.notes]);
  eq([done.marks.added, await marks(you)], [3, ids.map((id, i) => [id, `no. ${i}`])], 'and its mark comes to that date');
  await prisma.concert.updateMany({ where: { id: { in: ids } }, data: { venue: 'Club' } });
  const third = await newUser('three');
  await add(third, file);
  eq((await marks(third)).map(([id]) => id), ids, 'also when its page has another venue by now');
  // A hall's page has two shows that evening, and this server knows only the first
  const two = structuredClone(file);
  const cellar = { performers: [`${P}Birch`], venue: 'Cellar' };
  const [first, { name }] = two.concerts;
  two.concerts[1] = { ...first, name, listing: { ...first.listing, ...cellar }, sources: first.sources.map((s) => ({ ...s, artist: cellar.performers[0], said: { ...s.said!, ...cellar } })) };
  const fourth = await newUser('four');
  const halls = await add(fourth, two);
  eq([(await marks(fourth)).map(([id, notes]) => [id, notes]), halls.leftOut.concerts.length], [[[ids[0], 'no. 0'], [ids[2], 'no. 2']], 1], 'another show on that page is not it');
  await wipe();
  await foundOnly(file, tour);

  const here = [await store(listing(1, 30, ['Alder', 'Birch'], { city: `${P}Köln`, country: 'de', venue: 'Hall' })), await store(listing(2, 31, ['Cedar'], { venue: 'Hall' }))];
  const they = await newUser('one');
  const there = empty({ concerts: [
    from(listing(5001, 30, ['ALDER'], { city: `${P}Koln`, country: 'de', venue: null })), // another spelling, and posted before the venue was known
    from(listing(3, 31, ['Cedar'], { venue: 'Club' })), from(listing(5002, 30, ['Alder'], { city: `${P}Köln`, country: 'at', venue: 'Hall' })), from(listing(5003, 32, ['Cedar'], { venue: 'Hall' })),
  ] });
  there.marks = there.concerts.map((c) => mark(c.name));
  const outcome = await add(they, there);
  eq([await marks(they), outcome.leftOut.concerts.length], [[[here[0], null]], 3], 'a show this server has under another number is that one; not one at another hall, in another country or on another day');
  await wipe();
}

/** What only a search has found, into a server that doesn't have it, or knows better. `file`: of three dates of one page. */
async function foundOnly(file: Backup, tour: string) {
  const [one, two] = [await newUser('one'), await newUser('two')];
  const theirs = async (userId: number) => (await prisma.userConcert.findMany({ where: { userId }, orderBy: { notes: 'asc' }, include: { concert: { include: { cityMapping: true, sources: true } } } }))
    .map(({ notes, concert: c }) => [notes, concertDayKey(c.dateStart), concertDayKey(c.dateEnd), c.cityMapping.originalCity.slice(P.length), c.sources.length]);
  const all = [[30, 'Lisbon'], [30, 'Porto'], [31, 'Lisbon']].map(([d, city], i) => [`no. ${i}`, day(d as number), day(d as number), city, 1]);
  eq([(await add(one, file, { admin: true, dry: true })).concerts, (await add(one, file, { admin: true })).concerts, await theirs(one)], [3, 3, all], 'a band that plays twice on one day: both are stored, each with its mark');
  eq([(await add(two, file, { admin: true })).concerts, await theirs(two)], [0, all], 'and found again');
  const ours = { concert: { eventUrl: tour } };
  const { count } = await prisma.concertSource.updateMany({ where: ours, data: { wrongAt: now, goneAt: now } });
  await add(await newUser('three'), file, { admin: true });
  eq([await prisma.concertSource.count({ where: { ...ours, wrongAt: now, goneAt: now } }), await prisma.concertSource.count({ where: ours })], [count, count], 'what an admin has called wrong here stays so, whatever a file has');
  await wipe();

  // Its search has found since that the show is in Porto
  const [show] = file.concerts;
  const alone = { ...file, concerts: [show], marks: file.marks.filter((m) => m.concert === show.name) };
  const find = (more: object) => prisma.$transaction((tx) => writeRecord(tx, { artist: `${P}Alder`, event_url: tour, date_start: day(30), city: `${P}Porto`, country: 'pt', performers: [], ...more }, now - 60));
  const state = async () => JSON.stringify(await prisma.concert.findMany({ where: { eventUrl: tour }, include: { sources: true, artists: true } }));
  for (const [seenAt, when] of [[now - DAY, 'before'], [now - 1, 'after']] as const) {
    const seen = { ...alone, concerts: [{ ...show, seenAt, sources: show.sources.map((s) => ({ ...s, seenAt })) }] };
    await find({});
    const was = await state();
    for (const what of ['a city this server has never heard of', 'and one it knows']) {
      const who = await newUser(what);
      eq([(await add(who, seen, { admin: true })).concerts, await theirs(who), await state() === was], [0, [['no. 0', day(30), day(30), 'Porto', 1]], true], `the show has moved to another city here, found ${when} the file's: it stays there, and the mark comes to it (${what})`);
    }
    await wipe();
  }

  // Two bands on the road together, and an answer about each: they play twice on that day, too
  const birch = (c: BackupConcert): BackupConcert => ({ ...c, listing: { ...c.listing, performers: [`${P}Alder`, `${P}Birch`] },
    sources: [...c.sources, { ...c.sources[0], artist: `${P}Birch`, said: { ...c.sources[0].said!, performers: [`${P}Birch`] } }] });
  const three = await newUser('three');
  await add(three, { ...file, concerts: file.concerts.map(birch) }, { admin: true });
  eq([await theirs(three), await prisma.artistConcert.count({ where: { artist: { name: `${P}Birch` } } })], [all.map((a) => [...a.slice(0, 4), 2]), 3], 'two bands that play together twice on one day: both are at both shows');
  await wipe();
  await find({});
  await find({ artist: `${P}Birch`, city: `${P}Lisbon`, event_url: `https://hall.example/${P}`, performers: [`${P}Cedar`] });
  const four = await newUser('four');
  await add(four, { ...alone, concerts: [birch(show)] });
  eq((await theirs(four)).map((t) => t[3]), ['Lisbon'], 'one of them is where the file says, and the other elsewhere by now: it is the show of the first');
  await wipe();

  // The page of one of them has it no more
  await find({});
  const was = await state();
  const both = birch(show);
  const [ended, holds] = both.sources;
  const five = await newUser('five');
  await add(five, { ...alone, concerts: [{ ...both, sources: [{ ...ended, goneAt: now - DAY }, holds] }] }, { admin: true });
  const there = await prisma.concert.findMany({ where: { eventUrl: tour }, orderBy: { id: 'asc' }, include: { cityMapping: true } });
  eq([there.map((c) => c.cityMapping.originalCity.slice(P.length)), JSON.stringify(JSON.parse(await state()).slice(0, 1)) === was], [['Porto', 'Lisbon'], true], 'an answer that is gone takes nothing from what this server has found since');
  await wipe();
  await find({ city: `${P}Lisbon`, performers: [`${P}Dogwood`] });
  const seven = await newUser('seven');
  await add(seven, { ...alone, concerts: [{ ...show, listing: { ...show.listing, performers: [`${P}Cedar`, `${P}Alder`] }, sources: [{ ...ended, goneAt: now - DAY }] }] });
  eq((await theirs(seven)).map((t) => t[3]), ['Lisbon'], 'where nothing else is left it still says which show it is');
  await wipe();

  // A band's page names each day of a festival, an answer all of them
  const [source] = show.sources;
  const days = (from: number, to: number | null) => ({ ...source, said: { ...source.said!, date_start: day(from), date_end: to === null ? null : day(to) } });
  const fest = { ...alone, concerts: [{ ...show, listing: { ...show.listing, date_end: day(32) }, sources: [days(30, 32), days(31, null), days(32, null)] }] };
  const six = await newUser('six');
  await add(six, fest, { admin: true });
  eq(await theirs(six), [['no. 0', day(30), day(32), 'Lisbon', 3]], 'three answers from one page: each has a row of its own, and the festival its days');
  await wipe();
}

/** A trip to Wien, imported where one of its concerts is unknown and another fits into it. */
async function tripsAndNews() {
  console.log('What a user is told about an imported trip:');
  const me = await newUser('one');
  const wien = { city: `${P}Wien`, country: 'at' };
  const [a, b, c] = [listing(1, 30, ['Alder'], wien), listing(2, 31, ['Birch'], wien), listing(3, 32, ['Cedar'], wien)];
  const [inIt, fits] = [await store(a), await store(b)];
  await prisma.cityMapping.updateMany({ where: { originalCity: wien.city }, data: { latitude: 48.2082, longitude: 16.3738 } });
  // The user has waited for it since long ago, and it was added after the trip was saved elsewhere
  await prisma.userArtist.create({ data: { userId: me, artistId: await artist('Birch'), createdAt: 1000, updatedAt: 1000 } });
  await prisma.concert.update({ where: { id: fits }, data: { createdAt: now - DAY } });
  await prisma.artistConcert.updateMany({ where: { concertId: fits }, data: { createdAt: now - DAY } });
  const file = empty({
    settings: { HOME_CITY: { value: { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 }, changedAt: now - 9 * DAY } }, concerts: [from(a), from(c)],
    trips: [{ name: 'Wien', notes: null, out: day(29), back: day(34), concerts: [url(1), url(3)].map((concert) => ({ concert, must: false })), turnedDown: [], tells: ALL, visaTold: [], createdAt: now - 9 * DAY, updatedAt: now - 5 * DAY }],
  });
  await add(me, file);
  const messages = async () => {
    await remindEverybody(now + 60, '[test]');
    return prisma.notification.count({ where: { userId: me } });
  };
  const trip = () => prisma.trip.findFirstOrThrow({ where: { userId: me }, include: { concerts: { orderBy: { concertId: 'asc' } } } });
  const { id, newSince, concerts } = await trip();
  eq([newSince, concerts.map((r) => [r.concertId, r.knownDay, r.knownCityId !== null])], [now, [[inIt, today + 30 * DAY, true]]], 'it is planned here now, for the days its concerts have here');
  eq(await messages(), 0, 'what the server knew before is no news for it');

  await changeTells(me, id, { price: false });
  const late = await store(c);
  await prisma.artistConcert.updateMany({ where: { concertId: late }, data: { createdAt: 0 } });
  await add(me, file);
  const now2 = await trip();
  eq([now2.concerts.map((r) => r.concertId), now2.remindPrice], [[inIt, late], false], 'the same file adds a concert that was unknown, also when a reminder was switched since, which stays as it is');
  // As if it had been unknown again, while the trip here was planned anew
  const again = async (data: { dayBack?: number }, more: number[] = []) => {
    await prisma.tripConcert.deleteMany({ where: { tripId: id, concertId: { not: inIt } } });
    await prisma.tripConcert.createMany({ data: more.map((concertId) => ({ tripId: id, concertId, must: false })) });
    await prisma.trip.update({ where: { id }, data: { dayBack: now2.dayBack, ...data } });
    return [short(await add(me, file)).trips, (await trip()).concerts.map((r) => r.concertId)];
  };
  const other = await store(listing(4, 32, ['Dogwood'], wien));
  eq(await again({ dayBack: today + 31 * DAY }), [[0, 0], [inIt]], 'not when the trip here ends before it by now');
  eq(await again({}, [other]), [[0, 0], [inIt, other]], 'nor when another one is on that day');
  eq(await again({}), [[0, 1], [inIt, late]], 'else it does');
  await changePlan(me, id, (await trip()).version, { must: [], length: null, days: { out: now2.dayOut, back: now2.dayBack }, picks: [inIt] });
  eq([short(await add(me, file)), (await trip()).concerts.map((r) => r.concertId)], [NOTHING, [inIt]], 'one that they took out here stays out');

  await prisma.trip.update({ where: { id }, data: { newSince: now - 2 * DAY } });
  eq(await messages(), 1, 'planned earlier, there would have been a message');
  await wipe();
}

async function catalogue() {
  console.log("Concerts of an admin's file:");
  const me = await newUser('one');
  const live = await store(listing(1, 30, ['Alder'], { venue: 'Hall' }), now - 3600);
  const crawl = async (run: number, seenAt: number) => prisma.ingestBatch.create({ data: { batchId: `${P}${run}-pt-p1`, status: 'DONE', payload: '', listings: 3, firstDay: today, createdAt: seenAt } });
  for (const run of [1, 2, 3]) await crawl(run, now - (4 - run) * DAY);
  const bad = (n: number, more: object) => from(listing(n, 40 + n, ['Elm'], more));
  const file = empty({ concerts: [
    from(listing(21, 30, ['Alder'], { venue: 'Hall' }), { seenAt: now - 30 * DAY }), // posted again: the show that is there
    from(listing(22, 50, ['Birch']), { seenAt: now - 30 * DAY }), from(listing(23, 51, ['Cedar']), { seenAt: now }), from(listing(24, -9, ['Dogwood']), { seenAt: now - 30 * DAY }),
    bad(25, { country: 'zz' }), bad(26, { performers: [] }), bad(27, { event_url: 'javascript:alert(1)//-990000027.html' }), bad(28, { image_url: 'https://elsewhere.example/a.jpg', organizer_url: 'javascript:alert(1)' }),
  ] });
  file.marks = file.concerts.map((c) => mark(c.listing.event_url));
  const done = await add(me, file, { admin: true });
  eq([done.concerts, done.marks.added, done.leftOut.concerts.map((c) => c.why)], [4, 5, ['nobody knows its country', 'nobody is named as playing there', 'its address is none']], 'which ones are left out, and why');
  const row = async (n: number) => prisma.concert.findUniqueOrThrow({ where: { id: await idOf(url(n)) } });
  eq([await prisma.userConcert.count({ where: { userId: me, concertId: live } }), (await row(1)).delistedAt], [1, null], 'a show that is here under another number is that one, and still on');
  eq([(await row(22)).delistedAt, (await row(23)).delistedAt, (await row(24)).delistedAt], [now, null, null], 'one the last crawls would have found is gone; not one of the past');
  eq([(await row(28)).imageUrl, (await row(28)).organizerUrl], [null, null], 'no picture from elsewhere, and no link that is none');
  eq(await prisma.notification.count({ where: { userId: me } }), 0, 'and nobody is told');
  await wipe();
}

async function plays() {
  console.log('Plays:');
  const me = await newUser('one');
  const track = 't'.repeat(22);
  const collected = (...ago: number[]) => empty({ plays: { files: [], tracks: [[track, `${P}Alder`, null]], at: ago.map((s) => now - s), track: ago.map(() => 0) } });
  await prisma.spotifyPlay.createMany({ data: [100, 5000].map((s) => ({ userId: me, playedAt: now - s, trackId: track, artistName: `${P}Alder`, source: 'api' })) });
  eq([(await add(me, collected(5000, 3000, 100))).plays, await prisma.spotifyPlay.count({ where: { userId: me } })], [1, 3], 'what both servers have collected counts once');
  const file = empty({ plays: { files: [[now - 9000, now - 2000]], tracks: [[track, `${P}Alder`, null]], at: [9000, 5030, 2000].map((s) => now - s), track: [0, 0, 0] } });
  eq([(await add(me, file)).plays, (await prisma.spotifyPlay.findMany({ where: { userId: me }, orderBy: { playedAt: 'asc' } })).map((p) => [now - p.playedAt, p.source])],
    [3, [[9000, 'file'], [5030, 'file'], [2000, 'file'], [100, 'api']]], 'a history file replaces what was collected in its time');
  eq([(await add(me, collected(5000, 3000, 100))).plays, await prisma.spotifyPlay.count({ where: { userId: me } })], [0, 4], 'and that never comes back');
  await finishHistory(me);

  // As many as a long history has
  const n = 60_000;
  const at = Array.from({ length: n }, (_, i) => now - 300 * DAY + i * 200);
  const many = empty({ plays: { files: [[at[0], at[n - 1]]], tracks: Array.from({ length: 50 }, (_, i) => [String(i).padStart(22, '0'), `${P}Band ${i}`, null] as [string, string, null]), at, track: at.map((_, i) => i % 50) } });
  const [start, first] = [Date.now(), (await add(me, many)).plays];
  eq([first, (await add(me, many)).plays], [n, 0], `${n} plays are stored once (${Date.now() - start} ms)`);
  await wipe();
}

async function brokenOff() {
  console.log('Broken off in the middle:');
  const me = await fill();
  const file = await exportBackup(me, now);
  await wipe();
  const you = await newUser('two');
  const damaged = structuredClone(file);
  damaged.marks = []; // as if it had ended after the concerts
  damaged.trips = [];
  damaged.weeks = [];
  damaged.plays = { files: [], tracks: [], at: [], track: [] };
  await add(you, damaged, { admin: true });
  await Promise.all([add(you, file, { admin: true }), add(you, file, { admin: true })]);
  eqFile(await exportBackup(you, now), file, 'the same file completes it, also twice at once');
  await wipe();
}

async function main() {
  await wipe();
  const had = (await prisma.country.findMany({ select: { id: true } })).map((c) => c.id);
  try {
    for (const part of [roundTrip, withoutAdmin, twoStates, shows, mergedAndTrips, tripsAndNews, catalogue, plays, brokenOff]) await part();
  } finally {
    await wipe();
    await prisma.country.deleteMany({ where: { id: { notIn: had } } }); // the next file has the same database
    await prisma.$disconnect();
  }
  console.log(failed ? `\n${failed} failed` : '\nAll passed');
  process.exit(failed ? 1 : 0);
}
void main();
