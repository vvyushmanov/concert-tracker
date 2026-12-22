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
