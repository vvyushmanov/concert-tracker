import { concertId, expect, panel, prisma, test } from './fixtures';

test('a friend request is announced and accepted', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const mira = await prisma.user.findUniqueOrThrow({ where: { username: 'mira' } });
  await prisma.friendship.create({ data: { userId: mira.id, friendId: user.id, status: 'PENDING', ...stamps } });
  await page.goto('/friends');
  await page.getByRole('button', { name: 'Incoming (1)' }).click();
  await page.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText('Friend request accepted!')).toBeVisible();
  await page.getByRole('button', { name: 'Friends (1)' }).click();
  await expect(page.getByRole('heading', { name: 'mira' })).toBeVisible();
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
