import type { Page } from '@playwright/test';
import { concertId, expect, panel, prisma, test } from './fixtures';

/** The number at Friends, in the bar that this screen has. */
const requestsBadge = (page: Page) => page.getByRole('navigation').getByText(/^\d+\s*friend requests$/);

test('a friend request is announced and accepted', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const mira = await prisma.user.findUniqueOrThrow({ where: { username: 'mira' } });
  await prisma.friendship.create({ data: { userId: mira.id, friendId: user.id, status: 'PENDING', ...stamps } });
  await page.goto('/friends');
  await expect(requestsBadge(page).filter({ visible: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Incoming (1)' }).click();
  await page.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText('Friend request accepted!')).toBeVisible();
  await expect(requestsBadge(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Friends (1)' }).click();
  await expect(page.getByRole('heading', { name: 'mira' })).toBeVisible();
});

test('the bars follow a request that is declined, and one that meets its answer', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  const mira = await prisma.user.findUniqueOrThrow({ where: { username: 'mira' } });
  const asks = () => prisma.friendship.create({ data: { userId: mira.id, friendId: user.id, status: 'PENDING', createdAt: now, updatedAt: now } });
  await asks();
  await page.goto('/friends');
  await expect(requestsBadge(page).filter({ visible: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Incoming (1)' }).click();
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByText('Friend request declined')).toBeVisible();
  await expect(requestsBadge(page)).toHaveCount(0);

  // She asks, and the user asks her: friends at once, and the bell says so.
  await prisma.friendship.deleteMany({ where: { userId: mira.id, friendId: user.id } });
  await asks();
  await page.reload();
  await expect(requestsBadge(page).filter({ visible: true })).toHaveCount(1);
  await page.getByRole('textbox').fill('mira');
  await page.getByRole('button', { name: 'Send Request' }).click();
  await expect(page.getByText('Friend request auto-accepted!')).toBeVisible();
  await expect(requestsBadge(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
});

test('a friend request in the bell leads to the friends', async ({ page, user }) => {
  const mira = await prisma.user.findUniqueOrThrow({ where: { username: 'mira' } });
  await prisma.notification.create({
    data: { userId: user.id, type: 'FRIEND_REQUEST', fromUserId: mira.id, message: 'mira sent you a friend request', createdAt: Math.floor(Date.now() / 1000) },
  });
  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await page.getByRole('button', { name: /^mira sent you a friend request/ }).click();
  await expect(page).toHaveURL('/friends');
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
});

test('the bell shows the latest notifications, its page all of them', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  await prisma.notification.createMany({
    data: Array.from({ length: 30 }, (_, i) => ({ userId: user.id, type: 'CONCERT_GONE' as const, message: `Message number ${i + 1}.`, createdAt: now - 60 * (30 - i) })),
  });
  await page.goto('/friends');
  await page.getByRole('button', { name: 'Notifications, 30 unread' }).click();
  await expect(page.getByRole('button', { name: /^Message number \d+\./ })).toHaveCount(20);
  await page.getByRole('button', { name: 'View all notifications' }).click();
  await expect(page.getByRole('button', { name: 'All (30)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unread (30)' })).toBeVisible();
  await expect(page.getByText('Message number 1.', { exact: true })).toBeVisible();
});

test('"Mark all as read" leaves what came after the list was loaded', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  const make = (message: string, createdAt: number) => prisma.notification.create({ data: { userId: user.id, type: 'NEW_CONCERTS', message, createdAt } });
  for (let i = 0; i < 25; i++) await make(`Older ${i}`, now - 100 + i);
  await page.goto('/');
  await page.getByRole('button', { name: 'Notifications, 25 unread' }).click();
  await expect(page.getByText('Older 24')).toBeVisible();
  const late = await make('Came later', now);
  await page.getByRole('button', { name: 'Mark all read' }).click();
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' }), 'the five that the panel has no room for are read, too').toBeVisible();
  expect((await prisma.notification.findMany({ where: { userId: user.id, read: false } })).map((n) => n.id)).toEqual([late.id]);

  await page.goto('/notifications');
  await expect(page.getByText('Came later')).toBeVisible();
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  expect(await prisma.notification.count({ where: { userId: user.id, read: false } })).toBe(0);
});

test('the bell follows what is read and deleted on the page of notifications', async ({ page, user, allowErrors }) => {
  const now = Math.floor(Date.now() / 1000);
  await prisma.notification.createMany({
    data: [1, 2, 3].map((i) => ({ userId: user.id, type: 'CONCERT_GONE' as const, message: `Message number ${i}.`, createdAt: now - i })),
  });
  await page.goto('/notifications');
  const bell = (unread: number) => page.getByRole('button', { name: unread ? `Notifications, ${unread} unread` : 'Notifications', exact: true });
  const remove = page.getByRole('button', { name: 'Delete notification' });
  await expect(bell(3)).toBeVisible();
  await remove.first().click();
  await expect(remove).toHaveCount(2);
  await expect(bell(2)).toBeVisible();

  // The server is out for a moment: nothing looks read or deleted that isn't.
  allowErrors(/status of 503/);
  const alert = page.getByRole('main').getByRole('alert');
  await page.route('**/api/notifications**', (route) => (route.request().method() === 'GET' ? route.fallback() : route.fulfill({ status: 503, json: {} })));
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(alert).toHaveText("Couldn't save. Try again.");
  await expect(page.getByRole('button', { name: 'Unread (2)' })).toBeVisible();
  await page.unroute('**/api/notifications**');

  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('button', { name: 'Unread (0)' })).toBeVisible();
  await expect(bell(0)).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test('an answer that comes late does not put an old number back, nor a second delete an error', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 404/);
  const now = Math.floor(Date.now() / 1000);
  await prisma.notification.createMany({
    data: [1, 2, 3].map((i) => ({ userId: user.id, type: 'CONCERT_GONE' as const, message: `Message number ${i}.`, createdAt: now - i })),
  });
  // The bell's first question: answered now, delivered later.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  await page.route('**/api/notifications', async (route) => {
    if (route.request().method() !== 'GET' || !first) return route.continue();
    first = false;
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await page.goto('/notifications');
  const remove = page.getByRole('button', { name: 'Delete notification' });
  await expect(remove).toHaveCount(3);
  await remove.first().click();
  await expect(page.getByRole('button', { name: 'Notifications, 2 unread' })).toBeVisible();
  const late = page.waitForResponse((r) => r.url().endsWith('/api/notifications') && r.request().method() === 'GET');
  release();
  await (await late).finished();

  // Several at once, as after a double click on a slow connection.
  const { id } = await prisma.notification.findFirstOrThrow({ where: { userId: user.id } });
  const answers = await page.evaluate((url) => Promise.all(Array.from({ length: 8 }, () => fetch(url, { method: 'DELETE' }).then((r) => r.status === 404 || r.status))), `/api/notifications/${id}`);
  expect(answers.filter((status) => status !== true && status !== 200)).toEqual([]);
  await expect(page.getByRole('button', { name: 'Notifications, 2 unread' })).toBeVisible();
});

test('a notification is not shown as read once the session is over', async ({ page, user, context }) => {
  await prisma.notification.create({ data: { userId: user.id, type: 'CONCERT_GONE', message: 'Message number 1.', createdAt: Math.floor(Date.now() / 1000) } });
  await page.goto('/notifications');
  await expect(page.getByRole('button', { name: 'Unread (1)' })).toBeVisible();
  await page.waitForLoadState('networkidle'); // every answer renews the cookie
  await context.clearCookies();
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText("Couldn't save. Try again.");
  await expect(page.getByRole('button', { name: 'Unread (1)' })).toBeVisible();
});

test('notifications that cannot be loaded are not called none', async ({ page, allowErrors }) => {
  allowErrors(/status of 503/);
  await page.route('**/api/notifications**', (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto('/notifications');
  await expect(page.getByRole('main').getByRole('alert')).toHaveText("Couldn't load the notifications. Try again later.");
  await expect(page.getByText('No notifications yet')).toHaveCount(0);
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(page.getByRole('banner').getByRole('alert')).toBeVisible();
  await expect(page.getByText('No notifications', { exact: true })).toHaveCount(0);
});

test('a notification opens its concert and is read then', async ({ page, user }) => {
  const id = await concertId('Saint Voltage', 'Lyon');
  await prisma.notification.create({
    data: { userId: user.id, type: 'CONCERT_GONE', concertId: id, message: 'No longer listed: Saint Voltage - Tour, Lyon.', createdAt: Math.floor(Date.now() / 1000) },
  });
  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await page.getByRole('button', { name: /^No longer listed: Saint Voltage/ }).click();
  await expect(page).toHaveURL(`/?concert=${id}`);
  await expect(panel(page).getByRole('note')).toContainText('No longer listed');
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
});
