/** Telegram in the settings (#9). The bot's server is tests/fake-telegram.ts. */
import type { Page } from '@playwright/test';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';

/** A person writes to the bot, as Telegram's app does after a tap on Start. */
const say = (chat: object, text: string) => fetch(`${process.env.TELEGRAM_API_URL}/say`, { method: 'POST', body: JSON.stringify({ chat, text }) });
const inbox = async (chat: number): Promise<{ text: string }[]> => (await (await fetch(`${process.env.TELEGRAM_API_URL}/sent?chat=${chat}`)).json()).result;
const settings = (page: Page) => page.goto('/settings?tab=notifications');
const switchOf = (page: Page) => page.getByRole('checkbox', { name: 'Tell me in Telegram' });

test('Telegram is connected from the settings, switched and disconnected', async ({ page, user }) => {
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

  // The conditions hold for either channel, and go when both are off.
  const conditions = page.getByRole('heading', { name: 'What I hear about' });
  await page.getByRole('checkbox', { name: 'Tell me in the app' }).uncheck();
  await expect(conditions).toBeVisible();
  await switchOf(page).uncheck();
  await expect(conditions).toBeHidden();
  await switchOf(page).check();
  await expect.poll(async () => JSON.parse((await prisma.userSetting.findUniqueOrThrow({ where: { userId_key: { userId: user.id, key: 'NEWS_RULES' } } })).value)).toMatchObject({ bell: false, telegram: true });
  await page.reload();
  await expect(switchOf(page)).toBeChecked();

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect Telegram' })).toBeVisible();
  await expect(conditions).toBeHidden();
  expect(await prisma.telegramChat.count({ where: { userId: user.id } })).toBe(0);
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
  await page.route('**/api/settings/telegram', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: { available, connected: null, waiting: false } })
  );
  await settings(page);
  await expect(page.getByText("Messages in Telegram aren't set up on this server.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Telegram' })).toHaveCount(0);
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
});
