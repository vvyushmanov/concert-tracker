/**
 * Integration test for Telegram (#9): connecting a chat, and the message about new concerts in it.
 * Telegram is tests/fake-telegram.ts.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/telegram.test.ts
 */
import './require-test-db';
import { trimNotifications } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { DEFAULT_NEWS_RULES } from '@/lib/newsRules';
import { announceNewConcerts, changeNewsRules, getNewsRules } from '@/lib/newsDigest';
import { CODE_SECONDS, disconnect, getTelegramState, lookForChat, readMessages, startConnecting } from '@/lib/telegramChat';
import { sendDue } from '@/lib/telegramOutbox';
import { FAKE_TOKEN, FakeTelegram } from './fake-telegram';

const P = '__test_telegram_';
const DAY = 86_400;
const now = Math.floor(Date.now() / 1000);
const start = now - 20 * DAY;

const said: string[] = [];
const log = console.log;
console.log = (...line) => (/^\[(news|telegram)\]/.test(String(line[0])) ? said.push(line.join(' ')) : log(...line));
console.warn = console.error = (...line) => said.push(line.join(' '));

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function cleanup() {
  await prisma.artistConcert.deleteMany({ where: { concert: { eventName: { startsWith: P } } } });
  await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // chats, follows, settings and notifications too
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
}

const telegram = new FakeTelegram();

async function main() {
  await cleanup();
  process.env.TELEGRAM_API_URL = await telegram.listen();
  process.env.PUBLIC_URL = 'https://concerts.example/';
  delete process.env.TELEGRAM_BOT_TOKEN;

  const at = (t: number) => ({ createdAt: t, updatedAt: t });
  const country = await prisma.country.create({ data: { name: `${P}land`, code: 'qc', ...at(start) } });
  const place = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}town`, countryId: country.id, ...at(start) } });
  const city = await prisma.cityMapping.create({ data: { originalCity: `${P}town`, countryId: country.id, cityNormalizedId: place.id, source: 'manual', ...at(start) } });
  const artist = await prisma.artist.create({ data: { name: `${P}band`, ...at(start) } });
  const makeUser = async (name: string) => {
    const { id } = await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', notifiedUntil: start, ...at(start) } });
    await prisma.userArtist.create({ data: { userId: id, artistId: artist.id, playcount: 1, ...at(start) } });
    await prisma.userActiveCountry.create({ data: { userId: id, countryId: country.id, createdAt: start } });
    return id;
  };
  let n = 0;
  const concert = async (added: number) => {
    n += 1;
    const day = (Math.floor(now / DAY) + 30 + n) * DAY;
    const { id } = await prisma.concert.create({
      data: { eventName: `${P}${n}`, eventUrl: `https://example.com/${P}${n}`, dateStart: day, dateEnd: day, venue: 'x', performers: '[]', ticketLinks: '[]', cityMappingId: city.id, countryId: country.id, ...at(added) },
    });
    await prisma.artistConcert.create({ data: { artistId: artist.id, concertId: id, isPrimary: true, createdAt: added } });
    return id;
  };
  const code = (link: { url: string } | null) => new URL(link!.url).searchParams.get('start')!;
  const inbox = (chat: number) => telegram.sent.filter((m) => m.chat_id === String(chat)).map((m) => m.text);
  /** Send what is due → when the next try is. */
  const sendThen = async (t: number) => {
    await sendDue(t);
    return (await prisma.notification.aggregate({ _min: { telegramAt: true } }))._min.telegramAt;
  };
  const messages = (userId: number) => prisma.notification.findMany({ where: { userId }, orderBy: { id: 'asc' } });

  log('\nwithout a bot');
  const ann = await makeUser('ann');
  eq(await getTelegramState(ann), { available: false, connected: null, waiting: false }, 'the settings know there is none');
  eq(await startConnecting(ann), null, 'no link');
  await changeNewsRules(ann, { ...DEFAULT_NEWS_RULES, telegram: true });
  eq((await getNewsRules(ann)).telegram, false, 'Telegram without a chat stays off');
  eq(await sendThen(now), null, 'nothing to send with');

  log('\nconnecting');
  process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
  const bob = await makeUser('bob');
  const first = await startConnecting(ann);
  eq(first!.url.startsWith('https://t.me/concerts_test_bot?start='), true, 'the link opens the bot');
  eq((await getTelegramState(ann)).waiting, true, 'waiting for Start');
  const row = await prisma.telegramChat.findUniqueOrThrow({ where: { userId: ann } });
  eq(JSON.stringify(row).includes(code(first)), false, 'the code itself is not stored');
  const second = await startConnecting(ann);
  telegram.say({ id: 11, first_name: 'Stranger' }, '/start');
  telegram.say({ id: 11, first_name: 'Stranger' }, '/start nonsense');
  telegram.say({ id: 11, first_name: 'Stranger' }, `/start ${code(first)}`);
  telegram.say({ id: -5 }, `/start ${code(second)}`, { type: 'group' });
  await readMessages();
  eq((await getTelegramState(ann)).connected, null, 'an old link, a wrong code or a group connects nobody');
  eq(telegram.unread(), 0, 'what was read is confirmed');

  const bobs = await startConnecting(bob);
  telegram.say({ id: 12, username: 'bob' }, `/start ${code(bobs)}`);
  telegram.say({ id: 11, first_name: 'Ann', last_name: 'Lee' }, `/start ${code(second)}`);
  await Promise.all([readMessages(), readMessages()]);
  eq([await getTelegramState(ann), await getTelegramState(bob)].map((s) => s.connected), ['Ann Lee', '@bob'], 'one reading connects everybody who pressed Start');
  eq([(await getNewsRules(ann)).telegram, (await getNewsRules(ann)).bell], [true, true], 'and switches Telegram on, the bell stays');
  eq([inbox(11).length, inbox(12).length], [1, 1], 'each is greeted once');
  telegram.say({ id: 13 }, `/start ${code(second)}`);
  await readMessages();
  eq((await prisma.telegramChat.findUniqueOrThrow({ where: { userId: ann } })).chatId, '11', 'a link works once');

  const carl = await makeUser('carl');
  const old = await startConnecting(carl);
  telegram.say({ id: 14 }, `/start ${code(old)}`, { at: now + CODE_SECONDS + 60 });
  await readMessages();
  eq((await getTelegramState(carl)).connected, null, 'a link opened after ten minutes connects nobody');
  eq((await getTelegramState(carl, now + CODE_SECONDS + 60)).waiting, false, 'and nobody waits for it');
  // The page slept while they were in Telegram: it asks when the ten minutes are over.
  const late = await startConnecting(carl);
  await prisma.telegramChat.update({ where: { userId: carl }, data: { codeUntil: now - 60 } });
  telegram.say({ id: 14, username: 'carl' }, `/start ${code(late)}`, { at: now - 30 });
  eq((await lookForChat(carl)).connected, null, 'Start after the ten minutes: too late');
  telegram.say({ id: 14, username: 'carl' }, `/start ${code(late)}`, { at: now - 90 });
  eq((await lookForChat(carl)).connected, '@carl', 'Start in time counts, whenever it is read');
  eq([await changeNewsRules(carl, { others: 'none' }), (await getNewsRules(carl)).telegram], [true, true], 'a page that was open before changes only what was chosen on it');
  eq([await changeNewsRules(carl, { others: 'few' }), await changeNewsRules(carl, null), (await getNewsRules(carl)).others], [false, false, 'none'], 'what is no condition changes nothing');
  await changeNewsRules(carl, { others: 'all' });

  log('\nthe message');
  // From here on the clock is ours: everything new is an hour old and more.
  await prisma.user.updateMany({ where: { id: { in: [ann, bob, carl] } }, data: { notifiedUntil: start } });
  await changeNewsRules(bob, { ...(await getNewsRules(bob)), bell: false });
  await prisma.user.update({ where: { id: bob }, data: { notifiedUntil: start } });
  await changeNewsRules(carl, { ...(await getNewsRules(carl)), telegram: false });
  telegram.sent = [];
  await concert(now - 7200);
  await concert(now - 7200);
  await announceNewConcerts(now);
  eq(await sendThen(now), null, 'all sent, nothing waits');
  const [anns] = await messages(ann);
  eq(inbox(11).length, 1, 'one message for two concerts');
  eq([inbox(11)[0].includes(`<b>${P}band</b>`), inbox(11)[0].includes(`https://concerts.example/?news=${anns.id}`)], [true, true], 'who plays, and a link to the list');
  eq([anns.inApp, (await messages(bob))[0].inApp], [true, false], 'the bell keeps quiet for the one who switched it off');
  eq([inbox(12).length, inbox(14).length, (await messages(carl)).length], [1, 0, 1], 'Telegram for one, only the bell for the other');
  await sendDue(now + DAY / 2);
  eq(inbox(11).length, 1, 'and only once');

  log('\nwhen it does not work');
  const next = async (t: number, answers: Parameters<typeof telegram.answers.set>[1]) => {
    telegram.sent = [];
    telegram.answers.set('11', answers);
    await prisma.user.update({ where: { id: ann }, data: { notifiedUntil: start } });
    await prisma.notification.deleteMany({ where: { userId: ann } });
    await announceNewConcerts(t);
    return sendThen(t);
  };
  const due = await next(now, [{ status: 502, description: 'Bad Gateway' }]);
  eq([due! - now, inbox(11).length], [600, 0], 'an outage: again in ten minutes');
  eq(await sendThen(now + 60), due, 'not before');
  await sendDue(due!);
  eq(inbox(11).length, 1, 'then it arrives');
  eq((await next(now, [{ status: 429, description: 'Too Many Requests', retry_after: 1800 }]))! - now, 1800, 'too many requests: as long as they say');
  await prisma.notification.updateMany({ where: { userId: ann }, data: { telegramAt: null } });
  await next(now, [{ status: 400, description: "Bad Request: can't parse entities" }]);
  eq([inbox(11).length, inbox(11)[0]?.includes('<b>')], [1, false], 'a tag they stumble over: as plain text');
  await changeNewsRules(ann, { ...(await getNewsRules(ann)), bell: false });
  let t: number | null = await next(now, Array(20).fill({ status: 500, description: 'x' }));
  const [hidden] = await messages(ann);
  let tries = 1;
  while (t !== null && tries < 20) {
    t = await sendThen(t);
    tries++;
  }
  eq([tries, hidden.inApp, (await messages(ann))[0].inApp], [6, false, true], 'given up after six tries, and then it is under the bell');
  telegram.answers.clear();
  await next(now, []);
  await prisma.notification.updateMany({ where: { userId: ann }, data: { telegramAt: now, createdAt: now - 2 * DAY } });
  telegram.sent = [];
  await sendDue(now);
  eq([inbox(11).length, (await messages(ann))[0].inApp], [0, true], 'a message two days old is not sent any more');
  await next(now, [{ status: 502, description: 'Bad Gateway' }]);
  await changeNewsRules(ann, { telegram: false });
  await sendDue(now + 600);
  eq([inbox(11).length, (await messages(ann))[0].telegramAt, (await messages(ann))[0].inApp], [0, null, false], 'switched off since the last try: not sent, and nothing under a bell that is off');
  await changeNewsRules(ann, { telegram: true });
  await next(now, [{ status: 502, description: 'Bad Gateway' }]);
  await prisma.notification.create({ data: { userId: ann, type: 'NEW_CONCERTS', message: 'waits', concertIds: '[1,2]', createdAt: now, inApp: false, telegramAt: now + 9000 } });
  telegram.answers.set('11', [{ status: 403, description: 'Forbidden: bot was blocked by the user' }]);
  await sendDue(now + 600);
  const after = await getNewsRules(ann);
  eq([(await getTelegramState(ann)).connected, after.telegram, after.bell], [null, false, true], 'the bot was blocked: disconnected, and the bell takes over');
  eq((await messages(ann)).map((m) => [m.inApp, m.telegramAt]), [[true, null], [true, null]], 'with everything that was waiting');

  log('\nthe chat and the conditions agree');
  // Somebody deleted the chat by hand: the conditions still say Telegram.
  await prisma.telegramChat.create({ data: { userId: ann, chatId: '11', createdAt: now, updatedAt: now } });
  await changeNewsRules(ann, { telegram: true, bell: false });
  await next(now, [{ status: 502, description: 'Bad Gateway' }]);
  await prisma.telegramChat.delete({ where: { userId: ann } });
  await sendDue(now + 600);
  eq((await messages(ann)).map((m) => [m.inApp, m.telegramAt]), [[true, null]], 'a message without a chat goes under the bell');
  await prisma.telegramChat.create({ data: { userId: ann, chatId: '11', createdAt: now, updatedAt: now } });
  await changeNewsRules(ann, { telegram: true });
  // Another page saves a choice: it has read that Telegram is on, and then the chat is disconnected.
  let goOn = () => {};
  const saving = changeNewsRules(ann, { others: 'none' }, () => new Promise((resolve) => (goOn = resolve)));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const leaving = disconnect(ann);
  await new Promise((resolve) => setTimeout(resolve, 200));
  goOn();
  // Once more, if it has to start again
  const again = setInterval(() => goOn(), 20);
  await Promise.all([saving, leaving]);
  clearInterval(again);
  eq([(await getNewsRules(ann)).telegram, (await getNewsRules(ann)).others, (await getTelegramState(ann)).connected], [false, 'none', null], 'disconnected while a choice is saved: Telegram is off, and the choice counts');
  await prisma.notification.deleteMany({ where: { userId: ann } });
  const many = (count: number, inApp: boolean) =>
    prisma.notification.createMany({ data: Array.from({ length: count }, (_, i) => ({ userId: ann, type: 'NEW_CONCERTS' as const, message: 'x', createdAt: now - (inApp ? 1000 : 0) - i, inApp })) });
  await many(3, true);
  await many(120, false);
  await trimNotifications(ann);
  eq([await prisma.notification.count({ where: { userId: ann, inApp: true } }), await prisma.notification.count({ where: { userId: ann, inApp: false } })], [3, 100], 'those for Telegram only push none out of the bell');

  log('\nthe bot is gone');
  delete process.env.TELEGRAM_BOT_TOKEN;
  await prisma.notification.updateMany({ where: { userId: bob }, data: { telegramAt: now + 600, inApp: false } });
  eq([await sendThen(now), (await messages(bob))[0].inApp], [null, true], 'what waits goes under the bell');
  await prisma.user.update({ where: { id: bob }, data: { notifiedUntil: start } });
  await announceNewConcerts(now);
  const bobsLast = (await messages(bob)).pop()!;
  eq([(await messages(bob)).length, bobsLast.inApp, bobsLast.telegramAt], [2, true, null], 'and so does what comes, also with the bell off');
  process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;

  log('\ndisconnecting');
  await prisma.notification.updateMany({ where: { userId: bob }, data: { telegramAt: now + 600, inApp: false } });
  await disconnect(bob);
  eq([(await getTelegramState(bob)).connected, (await messages(bob))[0].telegramAt, (await messages(bob))[0].inApp, (await getNewsRules(bob)).bell], [null, null, false, false], 'nothing is sent there any more, and the bell stays off');
  eq(said.filter((line) => line.includes(FAKE_TOKEN)), [], 'the token is in no log line');
}

main()
  .catch((e) => {
    failed++;
    log(e);
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    telegram.close();
    log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
