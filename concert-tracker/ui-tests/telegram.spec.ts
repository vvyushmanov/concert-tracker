/** Telegram in the settings (#9). The bot's server is tests/fake-telegram.ts. */
import type { Page } from '@playwright/test';
import { concertId, expect, noSeriousProblems, prisma, sideways, test } from './fixtures';

/** A person writes to the bot, as Telegram's app does after a tap on Start. */
const say = (chat: object, text: string, at?: number) => fetch(`${process.env.TELEGRAM_API_URL}/say`, { method: 'POST', body: JSON.stringify({ chat, text, at }) });
const inbox = async (chat: number): Promise<{ text: string }[]> => (await (await fetch(`${process.env.TELEGRAM_API_URL}/sent?chat=${chat}`)).json()).result;
const settings = (page: Page) => page.goto('/settings?tab=notifications');
const rules = async (user: { id: number }) =>
  JSON.parse((await prisma.userSetting.findUniqueOrThrow({ where: { userId_key: { userId: user.id, key: 'NEWS_RULES' } } })).value);
const switchOf = (page: Page) => page.getByRole('checkbox', { name: 'Tell me in Telegram' });
const conditions = (page: Page) => page.getByRole('heading', { name: 'What I hear about' });
/** A chat that is connected already, and what the user hears where. */
async function chat(user: { id: number }, said: { bell: boolean; telegram: boolean }) {
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  await prisma.telegramChat.create({ data: { userId: user.id, chatId: String(user.id), name: '@annlee', ...stamps } });
  await prisma.userSetting.create({ data: { userId: user.id, key: 'NEWS_RULES', value: JSON.stringify({ ...said, others: 'all', countries: [], km: null }), valueType: 'json', ...stamps } });
}

test('Telegram is connected from the settings', async ({ page, user }) => {
  await settings(page);
  await page.getByRole('button', { name: 'Connect Telegram' }).click();
  const open = page.getByRole('link', { name: 'Open Telegram' });
  await expect(open).toHaveAttribute('href', /^https:\/\/t\.me\/concerts_test_bot\?start=[\w-]{32}$/);
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
  await say({ id: user.id, username: `tg${user.id}` }, `/start ${new URL((await open.getAttribute('href'))!).searchParams.get('start')}`);

  await expect(switchOf(page)).toBeChecked();
  await expect(page.getByText(`Connected: @tg${user.id}`)).toBeVisible();
  await expect.poll(async () => (await inbox(user.id)).map((m) => m.text), 'the bot greets once').toEqual([expect.stringMatching(/^Connected\./)]);

  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
});

test('the conditions hold for either channel, and go when both are off or Telegram is disconnected', async ({ page, user }) => {
  await chat(user, { bell: true, telegram: true });
  await settings(page);
  await page.getByRole('checkbox', { name: 'Tell me in the app' }).uncheck();
  await expect(conditions(page)).toBeVisible();
  await switchOf(page).uncheck();
  await expect(conditions(page)).toBeHidden();
  await expect.poll(() => rules(user)).toMatchObject({ bell: false, telegram: false });
  await switchOf(page).check();
  await expect.poll(() => rules(user)).toMatchObject({ bell: false, telegram: true });
  await page.reload();
  await expect(switchOf(page)).toBeChecked();
  await expect(conditions(page)).toBeVisible();

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect Telegram' })).toBeVisible();
  await expect(conditions(page)).toBeHidden();
  expect(await prisma.telegramChat.count({ where: { userId: user.id } })).toBe(0);
});

test('when the server has lost its bot, the messages come under the bell, unless they are switched off here', async ({ page, user }) => {
  await chat(user, { bell: false, telegram: true });
  let bot = false;
  await page.route('**/api/settings/telegram', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...(await answer.json()), available: bot } });
  });
  await settings(page);
  const underBell = page.getByText('Until it can, the messages come under the bell.');
  await expect(underBell).toBeVisible();
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
  await switchOf(page).uncheck();
  await expect(underBell).toBeHidden();
  await expect.poll(() => rules(user)).toMatchObject({ bell: false, telegram: false });
  bot = true;
  await switchOf(page).check();
  await expect(page.getByText("This server can't send to Telegram now.")).toBeHidden();
});

test('a page that was open before the chat was connected does not switch it off', async ({ page, user }) => {
  await settings(page);
  await expect(page.getByRole('button', { name: 'Connect Telegram' })).toBeVisible();
  await chat(user, { bell: true, telegram: true }); // meanwhile, on the phone

  await page.getByRole('radio', { name: 'None' }).check();
  await expect.poll(() => rules(user)).toEqual({ bell: true, telegram: true, others: 'none', countries: [], km: null });

  // And the other way round: disconnected elsewhere, so it can't be switched on here.
  await page.reload();
  await expect(switchOf(page)).toBeChecked();
  const seen = page.waitForResponse('**/api/settings/telegram'); // after saving, the page looks at the chat
  await switchOf(page).uncheck();
  await seen;
  expect((await rules(user)).telegram).toBe(false);
  await prisma.telegramChat.delete({ where: { userId: user.id } });
  await switchOf(page).click();
  await expect(page.getByRole('button', { name: 'Connect Telegram' })).toBeVisible();
  expect((await rules(user)).telegram).toBe(false);
});

test('Start was pressed in time, but the phone had put the page away', async ({ page, user }) => {
  await settings(page);
  await page.getByRole('checkbox', { name: 'Tell me in the app' }).uncheck();
  await page.getByRole('button', { name: 'Connect Telegram' }).click();
  const start = new URL((await page.getByRole('link', { name: 'Open Telegram' }).getAttribute('href'))!).searchParams.get('start');
  await page.goto('/login'); // the page is gone
  const now = Math.floor(Date.now() / 1000);
  await prisma.telegramChat.update({ where: { userId: user.id }, data: { codeUntil: now - 60 } });
  await say({ id: user.id, username: `tg${user.id}` }, `/start ${start}`, now - 90);
  await settings(page);
  await expect(switchOf(page)).toBeChecked();
  await expect(page.getByRole('heading', { name: 'What I hear about' })).toBeVisible();
});

test('asking for the conditions again takes nothing back and hides nothing', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 503/);
  const now = Math.floor(Date.now() / 1000);
  await prisma.telegramChat.create({ data: { userId: user.id, chatId: String(user.id), name: '@annlee', createdAt: now, updatedAt: now } });
  // With a chat the page asks twice. The second answer is held back, and was given before the choices below.
  let asked = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let answer: 'late' | 'none' = 'late';
  await page.route('**/api/settings/news', async (route) => {
    if (route.request().method() !== 'GET' || ++asked < 2) return route.continue();
    if (answer === 'none') return route.fulfill({ status: 503, json: {} });
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await settings(page);
  await expect.poll(() => asked).toBe(2);
  const none = page.getByRole('radio', { name: 'None' });
  await none.check();
  await switchOf(page).check();
  const answered = page.waitForResponse((r) => r.url().endsWith('/api/settings/news') && r.request().method() === 'PATCH');
  release();
  await answered;
  await expect.poll(() => rules(user)).toMatchObject({ others: 'none', telegram: true });
  await expect(none).toBeChecked();
  await expect(switchOf(page)).toBeChecked();

  asked = 0;
  answer = 'none';
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: "Couldn't load your choices." })).toBeVisible();
  await expect(none).toBeChecked();
});

test('the page goes on waiting after it was left, and a bad connection is said', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500/);
  await settings(page);
  await page.getByRole('button', { name: 'Connect Telegram' }).click();
  const start = new URL((await page.getByRole('link', { name: 'Open Telegram' }).getAttribute('href'))!).searchParams.get('start');
  await page.reload();
  await expect(page.getByText('Waiting for Start in the chat with the bot.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Get a new link' })).toBeVisible();
  await noSeriousProblems(page);
  await say({ id: user.id, username: `tg${user.id}` }, `/start ${start}`);
  await expect(switchOf(page)).toBeChecked();

  let broken = 'DELETE';
  await page.route('**/api/settings/telegram', (route) => (route.request().method() === broken ? route.fulfill({ status: 500, json: {} }) : route.continue()));
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "Couldn't disconnect. Try again." })).toBeVisible();
  await expect(switchOf(page)).toBeChecked();
  broken = 'GET';
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: "Couldn't ask for the state of Telegram." })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Tell me in the app' })).toBeChecked();
});

test('a link nobody opened in time asks for a new one', async ({ page, user }) => {
  await settings(page);
  await page.getByRole('button', { name: 'Connect Telegram' }).click();
  await expect(page.getByRole('link', { name: 'Open Telegram' })).toBeVisible();
  await prisma.telegramChat.update({ where: { userId: user.id }, data: { codeUntil: 1 } });
  await expect(page.getByRole('alert').filter({ hasText: 'That link is too old now.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Telegram' })).toBeVisible();
});

test('a server without a bot says so, and one that does not answer too', async ({ page, allowErrors }) => {
  allowErrors(/503/);
  let available = false;
  let connected: string | null = null;
  await page.route('**/api/settings/telegram', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: { available, connected, waiting: false } })
  );
  await settings(page);
  await expect(page.getByText("Messages in Telegram aren't set up on this server.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Telegram' })).toHaveCount(0);
  // One that had a bot before: the choice is still theirs.
  connected = '@annlee';
  await page.reload();
  await expect(page.getByText("This server can't send to Telegram now.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await expect(switchOf(page)).not.toBeChecked();
  await expect(page.getByText('the messages come under the bell')).toHaveCount(0);
  connected = null;
  available = true;
  await page.reload();
  await page.getByRole('button', { name: 'Connect Telegram' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "Telegram doesn't answer." })).toBeVisible();
});

test('a message for Telegram only is not under the bell', async ({ page, user }) => {
  const message = (text: string, inApp: boolean) =>
    prisma.notification.create({ data: { userId: user.id, type: 'NEW_CONCERTS', message: text, concertIds: '[1,2]', createdAt: Math.floor(Date.now() / 1000), inApp } });
  await message('2 new concerts in Telegram.', false);
  await message('2 new concerts here.', true);
  await page.goto('/notifications');
  await expect(page.getByText('2 new concerts here.')).toBeVisible();
  await expect(page.getByText('2 new concerts in Telegram.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
  // It may still come here, if Telegram never gets it. Then it is unread.
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('button', { name: 'Unread (0)' })).toBeVisible();
  expect(await prisma.notification.count({ where: { userId: user.id, read: false, inApp: false } })).toBe(1);
});

test('deleted under the bell, the message in Telegram still opens its concerts', async ({ page, user }) => {
  const [a, b] = [await concertId('Saint Voltage', 'Lyon'), await concertId('Hollow Kin', 'Tbilisi')];
  const { id } = await prisma.notification.create({
    data: { userId: user.id, type: 'NEW_CONCERTS', message: '2 new concerts.', concertIds: JSON.stringify([a, b]), createdAt: Math.floor(Date.now() / 1000), telegramTries: 1 },
  });
  await page.goto('/notifications');
  await page.getByRole('button', { name: 'Delete notification' }).click();
  await expect(page.getByText('No notifications yet')).toBeVisible();
  await page.reload();
  await expect(page.getByText('No notifications yet')).toBeVisible();
  await page.goto(`/?news=${id}`);
  await expect(page.getByText(/^2 new concerts from your notification of/)).toBeVisible();
  await expect(page).toHaveURL(`/?news=${id}`);
});
