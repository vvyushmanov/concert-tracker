/**
 * What a user is told about a saved trip (#220): the visa, a concert that is moved, a new one that fits into it. Each once, whoever looks, and nothing for a trip that is over, deleted, or switched off. The
 * price of the flights is tests/trip-fares.test.ts, a cancelled concert tests/delisted.test.ts. Telegram is tests/fake-telegram.ts.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/trip-reminders.test.ts
 */
import './require-test-db';
import type { NotificationType } from '@prisma/client';
import { concertDayKey, DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { setDepartures, setHome } from '@/lib/homeCity';
import { saidBy, storeSaid } from '@/lib/ingest/said';
import { changeNewsRules, getNewsRules, tellEverybody } from '@/lib/newsDigest';
import { prisma } from '@/lib/prisma';
import { sendDue } from '@/lib/telegramOutbox';
import { remindEverybody, tellUsers } from '@/lib/trips/reminders';
import { changePlan, changeTells, deleteTrip, getTrip, parseTells, restoreTrip, saveTrip, turnDownConcert, type SavedPlan } from '@/lib/trips/saved';
import { setVisas } from '@/lib/trips/visaSettings';
import { dayText } from '@/lib/trips/view';
import { FAKE_TOKEN, FakeTelegram } from './fake-telegram';

process.env.AUTH_SECRET ??= 'a secret for the tests';
const P = '__test_remind_';
const now = Math.floor(Date.now() / 1000);
const today = serverToday(now);
const HOUR = 3600;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const at = (t: number) => ({ createdAt: t, updatedAt: t });

async function cleanup() {
  await prisma.userConcert.deleteMany({ where: { concert: { eventName: { startsWith: P } } } });
  await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.jobRun.deleteMany();
}

async function run() {
  await cleanup();
  const telegram = new FakeTelegram();
  process.env.TELEGRAM_API_URL = await telegram.listen();
  process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
  process.env.PUBLIC_URL = 'https://concerts.example';

  // Real codes: the rules for visas go by them
  const country = await prisma.country.create({ data: { name: `${P}Austria`, code: 'at', ...at(now) } });
  const serbia = await prisma.country.create({ data: { name: `${P}Serbia`, code: 'rs', ...at(now) } });
  const city = async (name: string, latitude: number, longitude: number, same?: number, countryId = country.id) => {
    const normalized = same ?? (await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId, ...at(now) } })).id;
    const { id } = await prisma.cityMapping.create({ data: { originalCity: P + name, countryId, cityNormalizedId: normalized, latitude, longitude, source: 'manual', ...at(now) } });
    return { id, normalized };
  };
  const wien = await city('Wien', 48.2082, 16.3738);
  const vienna = await city('Vienna', 48.2082, 16.3738, wien.normalized);
  const linz = await city('Linz', 48.3069, 14.2858);
  const subotica = await city('Subotica', 46.1, 19.6658, undefined, serbia.id);
  let chats = 20;
  const user = async (name: string) => {
    const { id } = await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', notifiedUntil: now, ...at(now) } });
    await prisma.userActiveCountry.create({ data: { userId: id, countryId: country.id, createdAt: now - DAY } });
    await setHome(id, { name: 'Lisbon, Portugal', lat: 38.72, lon: -9.14 });
    await setDepartures(id, null);
    await prisma.telegramChat.create({ data: { userId: id, chatId: String(++chats), name, ...at(now) } });
    await changeNewsRules(id, { ...(await getNewsRules(id)), telegram: true });
    return id;
  };
  /** `added`: when it came; `fans`: who follows its artist. */
  const show = async (name: string, day: number, fans: number[], { where = wien.id, added = now - DAY, days = 1 } = {}) => {
    const artist = await prisma.artist.create({ data: { name: P + name, ...at(now) } });
    await prisma.userArtist.createMany({ data: fans.map((userId) => ({ userId, artistId: artist.id, playcount: 50, ...at(now - DAY) })) });
    const dateStart = today + day * DAY;
    return (await prisma.concert.create({ data: {
      eventName: P + name, eventUrl: `https://test.local/${P}${name}`, dateStart, dateEnd: dateStart + (days - 1) * DAY, venue: 'Hall', cityMappingId: where, countryId: where === subotica.id ? serbia.id : country.id,
      performers: JSON.stringify([P + name]), ticketLinks: '[]', ...at(added), artists: { create: { artistId: artist.id, isPrimary: true, createdAt: added } },
    } })).id;
  };
  const plan = (out: number, back: number, picks: number[]): SavedPlan => ({ must: [], length: null, days: { out: today + out * DAY, back: today + back * DAY }, picks });
  const save = async (userId: number, name: string, p: SavedPlan) => (await saveTrip(userId, name, p))!.id;
  const told = async (userId: number, type?: NotificationType) =>
    (await prisma.notification.findMany({ where: { userId, type }, orderBy: { id: 'asc' } })).map((n) => n.message.replaceAll(P, ''));
  /** One look by two processes at the same moment, `days` from now. */
  const look = async (days: number) => {
    const runs = await Promise.all([1, 2].map(() => remindEverybody(now + days * DAY, '[t]')));
    if (runs.some((r) => r.outcome !== 'DONE')) eq(runs.map((r) => r.error), [null, null], 'every trip was looked at');
  };
  const on = (day: number) => dayText(today + day * DAY);

  console.log('The visa:');
  {
    // Six weeks before they leave: the last day is in 18 days
    const me = await user('visa');
    await setHome(me, { name: 'London, United Kingdom', lat: 51.51, lon: -0.13 }); // who lives in a Schengen country needs none for another
    await setVisas(me, { passport: 'tr', own: {} });
    const alder = await show('Alder', 61, [me]);
    const id = await save(me, 'Wien', plan(60, 63, [alder]));
    const late = await save(me, 'Soon', plan(45, 48, [await show('Late', 46, [me])])); // three days are left when it is saved
    await look(3);
    eq(await told(me), [], '15 days before the last day: nothing yet, nor for a trip that was saved later than that');
    await look(4);
    await look(5);
    eq(await told(me), [`Two weeks left to apply for a visa for your trip “Wien”: the last day is ${on(18)}.`], 'two weeks before, once, also when two processes look');
    await look(12);
    await look(18);
    await look(19);
    eq((await told(me)).slice(1), [`6 days left to apply for a visa for your trip “Wien”: the last day is ${on(18)}.`], 'a week before, once more, with the days that are left; after the last day nothing');
    // Put off by three weeks: another last day
    await changePlan(me, id, 1, plan(81, 84, [await show('Aspen', 82, [me])]));
    await look(26);
    eq((await told(me)).length, 3, 'the trip is put off: there is a new last day to tell');
    await prisma.notification.deleteMany({ where: { userId: me } });
    await prisma.tripTold.deleteMany({ where: { trip: { userId: me } } });
    await look(35);
    await look(36);
    eq((await told(me)).length, 1, 'when nobody looked for so long: only the nearer one');
    await prisma.notification.deleteMany({ where: { userId: me } });
    await prisma.tripTold.deleteMany({ where: { trip: { userId: me } } });
    await changeTells(me, id, { visa: false });
    await look(26);
    await changeTells(me, id, { visa: true });
    await deleteTrip(me, id);
    await look(26);
    eq(await told(me), [], 'switched off or deleted: nothing');
    await restoreTrip(me, id);
    await setVisas(me, { passport: 'at', own: {} });
    await look(26);
    eq(await told(me), [], 'nor for somebody who needs none');
    await deleteTrip(me, late);

    // Two visas, the last days a week apart: 18 and 25 days from now
    const two = await user('visas');
    await setHome(two, { name: 'London, United Kingdom', lat: 51.51, lon: -0.13 });
    await setVisas(two, { passport: 'tr', own: { rs: { say: 'visa', until: null, weeks: 5 } } });
    await save(two, 'Both', plan(60, 66, [alder, await show('Across', 64, [two], { where: subotica.id })]));
    for (const day of [4, 11, 11, 18, 18, 18, 25]) await look(day);
    eq((await told(two)).map((m) => m.split(' to apply')[0] + m.slice(-11, -1)), [['Two weeks left', 18], ['A week left', 18], ['Two weeks left', 25], ['A week left', 25]].map(([text, day]) => text + on(day as number).padStart(10, ' ').slice(-10)), 'two visas: each has its own reminders, once');
  }

  console.log('A concert is moved:');
  {
    const [me, other] = [await user('moved'), await user('moved2')];
    const birch = await show('Birch', 61, [me]);
    const id = await save(me, 'Birch trip', plan(60, 63, [birch]));
    await save(other, 'Quiet', plan(60, 63, [birch]));
    await changeTells(other, (await prisma.trip.findFirstOrThrow({ where: { userId: other } })).id, { gone: false });
    const move = (data: object) => prisma.concert.update({ where: { id: birch }, data });
    await look(1);
    await move({ cityMappingId: vienna.id });
    await move({ dateEnd: today + 62 * DAY });
    await look(1);
    eq(await told(me), [], 'nothing changed, another spelling of the city, a second day: no message');
    await move({ dateStart: today + 62 * DAY });
    await look(1);
    await look(2);
    eq(await told(me), [`Moved: Birch is on ${on(62)} now, it was planned for ${on(61)}. Check your trip “Birch trip”.`], 'on another day: once');
    await move({ dateStart: today + 61 * DAY, dateEnd: today + 61 * DAY, cityMappingId: linz.id });
    await look(2);
    eq((await told(me))[1], `Moved: Birch is on ${on(61)} in Linz now, it was planned for ${on(62)}. Check your trip “Birch trip”.`, 'on another day and in another city: one message');
    eq(await told(other), [], 'who switched it off hears nothing');
    await changeTells(other, (await prisma.trip.findFirstOrThrow({ where: { userId: other } })).id, { gone: true });
    await look(2);
    eq(await told(other), [], 'nor about it later, when it is on again');
    const [n] = await prisma.notification.findMany({ where: { userId: me } });
    eq([n.type, n.tripId, n.concertId], ['TRIP', id, null], 'it leads to the trip');
    const says = (day: number, last = day) => storeSaid(saidBy({ date_start: concertDayKey(today + day * DAY), date_end: concertDayKey(today + last * DAY), city: `${P}Linz`, country: 'Austria', performers: [`${P}Birch`] }), { city: `${P}Linz`, country: 'Austria' });
    const page = { sourceId: `web:0:${P}birch`, concertId: birch };
    await prisma.concertSource.create({ data: { ...page, eventUrl: 'https://test.local/tour', said: says(61), firstSeenAt: now, lastSeenAt: now } });
    await move({ dateStart: today + 60 * DAY, dateEnd: today + 62 * DAY });
    await look(2);
    eq((await told(me)).length, 2, 'the page of a band has it on that day, and another one names more days of the festival (#345): nothing');
    await prisma.concertSource.update({ where: { sourceId: page.sourceId }, data: { said: says(60) } });
    await look(2);
    // The crawl has it, too, and there it begins a day earlier
    await prisma.concertSource.update({ where: { sourceId: page.sourceId }, data: { said: says(60, 61) } });
    await prisma.concertSource.create({ data: { sourceId: `cm:${P}birch`, concertId: birch, eventUrl: 'https://test.local/listing', leads: true, lastSeenAt: now } });
    await move({ dateStart: today + 59 * DAY, dateEnd: today + 61 * DAY });
    await look(2);
    eq((await told(me)).slice(2), [[60, 61], [59, 60]].map(([is, was]) => `Moved: Birch is on ${on(is)} now, it was planned for ${on(was)}. Check your trip “Birch trip”.`),
      'the page has it on another day now, or a listing begins earlier: moved, also when the planned day is one of the days');
    await move({ dateStart: today + 90 * DAY, dateEnd: today + 90 * DAY });
    await look(64);
    eq((await told(me)).length, 4, 'a trip that is over: nothing');
  }

  console.log('A new concert fits:');
  {
    const me = await user('near');
    const dogwood = await show('Dogwood', 61, [me]);
    const elder = await show('Elder', 63, [me]); // there before
    const id = await save(me, 'Near', plan(60, 65, [dogwood]));
    const nothing = await save(me, 'Empty', plan(60, 65, [elder]));
    await changePlan(me, nothing, 1, plan(60, 65, []));
    await look(1);
    eq(await told(me), [], 'what was there when the trip was saved is not new');
    const added = now + DAY;
    const fir = await show('Fir', 64, [me], { added });
    await show('Same day', 61, [me], { added });
    await show('Other days', 80, [me], { added });
    await show('Nobody’s', 64, [], { added });
    await look(2);
    await look(3);
    eq(await told(me), [`A new concert fits into your trip “Near”: Fir in Wien, ${on(64)}.`], 'one of their artists, on a free day: once, and nothing for a trip without a concert');
    await tellEverybody(now + 3 * DAY, '[t]');
    const news = await prisma.notification.findFirstOrThrow({ where: { userId: me, type: 'NEW_CONCERTS' } });
    eq((JSON.parse(news.concertIds!) as number[]).includes(fir) || news.concertId === fir, false, 'and the message after the crawl leaves it out');
    eq((JSON.parse(news.concertIds!) as number[]).length, 2, 'but has the others');

    const gum = await show('Gum', 62, [me], { added: now + 4 * DAY });
    await turnDownConcert(me, id, gum);
    const holly = await show('Holly', 63, [me], { added: now + 4 * DAY });
    await prisma.concert.update({ where: { id: holly }, data: { delistedAt: now } });
    await changeTells(me, id, { near: false });
    await show('Iris', 65, [me], { added: now + 4 * DAY });
    await look(5);
    eq((await told(me, 'TRIP')).length, 1, 'not one they turned down, one that is gone, or any while it is switched off');
    await changeTells(me, id, { near: true });
    await prisma.trip.update({ where: { id }, data: { newSince: now + 5 * DAY } }); // the clock of the test
    await look(6);
    eq((await told(me, 'TRIP')).length, 1, 'nor what came in that time, once it is on again');
    for (const [i, name] of ['Juniper', 'Kapok', 'Larch', 'Maple', 'Nutmeg'].entries()) await show(name, [62, 63, 64, 63, 62][i], [me], { added: now + 6 * DAY });
    await look(7);
    const many = (await told(me, 'TRIP')).slice(1);
    eq([many.length, many[0]?.startsWith('5 new concerts fit into your trip “Near”: '), many[0]?.endsWith(' and 2 more.')], [1, true, true], 'many at once are one message');
    await look(60);
    eq((await told(me, 'TRIP')).length, 2, 'nothing on the day they leave');

    await changePlan(me, id, 1, plan(60, 65, [dogwood, elder]));
    await changePlan(me, id, 2, plan(60, 65, [dogwood]));
    eq((await getTrip(me, id))!.turnedDown.sort(), [elder, gum].sort(), 'one that was taken out is not wanted either');
    await changePlan(me, id, 3, plan(60, 65, [dogwood, elder]));
    eq((await getTrip(me, id))!.turnedDown, [gum], 'until it is back in the trip');
    await deleteTrip(me, nothing);

    // The release before this one saves trips, too, while this one starts
    const old = await user('old');
    await show('Willow', 63, [old], { added: now - 3_600 });
    await prisma.trip.update({ where: { id: await save(old, 'Old', plan(60, 65, [dogwood])) }, data: { newSince: 0 } });
    await look(1);
    eq(await told(old), [], 'one that was there when the trip was saved isn’t new, whoever saved it');
  }

  console.log('In Telegram:');
  {
    const me = await user('tele');
    const oak = await show('Oak', 61, [me]);
    const id = await save(me, 'Rock & <Roll>', plan(60, 65, [oak]));
    await prisma.notification.updateMany({ data: { telegramAt: null } });
    await show('Pine', 63, [me], { added: now + DAY });
    telegram.sent = [];
    await tellUsers(now + 2 * DAY);
    await sendDue(now + 2 * DAY);
    const sent = telegram.sent.filter((m) => m.chat_id === String(chats)).map((m) => m.text.replaceAll(P, ''));
    eq(sent, [`A new concert fits into your trip “Rock &amp; &lt;Roll&gt;”: Pine in Wien, ${on(63)}.\n\n<a href="https://concerts.example/trips/${id}">Open the trip</a>`], 'one message with a link to the trip, and none about the same concert after it');
    const run = await prisma.jobRun.findFirstOrThrow({ where: { job: 'news' } });
    eq([run.outcome, run.summary?.startsWith('trips: 1 message(s)')], ['DONE', true], 'the job says what it did');
    await show('Rowan', 64, [me], { added: now + 3 * DAY });
    await look(4);
    await deleteTrip(me, id);
    telegram.sent = [];
    await sendDue(now + 4 * DAY + HOUR);
    eq([telegram.sent.length, await prisma.notification.count({ where: { userId: me, telegramAt: { not: null } } })], [0, 0], 'deleted before it was sent: it isn’t');
  }

  eq([parseTells({ visa: false }), parseTells({}), parseTells({ visa: 1 }), parseTells({ constructor: true }), parseTells([true]), parseTells(null)], [{ visa: false }, null, null, null, null, null], 'What a browser sends: only switches there are');
  telegram.close();
}

run()
  .catch((e) => {
    failed++;
    console.error(e);
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(failed ? `\n${failed} failed` : '\nAll passed');
    process.exit(failed ? 1 : 0);
  });
