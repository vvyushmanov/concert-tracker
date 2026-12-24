import { expect, fewUsers, noSeriousProblems, prisma, test } from './fixtures';

test.use({ role: 'ADMIN' });

// One set of global settings for everybody: a copy of this test at the same time would write over it.
const KEY = 'IGNAV_API_KEY';
const forget = () => prisma.setting.updateMany({ where: { key: KEY }, data: { value: '' } });

test('a flight key is saved in the settings and says how much was used', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
  await forget();
  try {
    await page.goto('/admin/settings');
    const key = page.getByLabel(/^IGNAV API KEY/);
    await expect(key).toHaveValue('');
    await key.fill('made-up-key');
    await page.getByRole('button', { name: 'Save Global Settings' }).click();
    await expect(page.getByText('Global settings saved successfully')).toBeVisible();
    await page.reload();
    await expect(key).toHaveValue('made-up-key');
    await expect(page.getByText('Requests used: 0 of 40 today, 0 of 300 in 30 days')).toBeVisible();
  } finally {
    await forget();
  }
});

test('the settings list the keys in use, and none of what is gone is stored', async ({ page }) => {
  await page.goto('/admin/settings');
  await expect(page.locator('label[for$="_KEY"] > span:first-child, label[for$="_TOKEN"] > span:first-child, label[for*="_CLIENT_"] > span:first-child'))
    .toHaveText(['FANART API KEY', 'TRAVELPAYOUTS TOKEN', 'IGNAV API KEY', 'SPOTIFY CLIENT ID', 'SPOTIFY CLIENT SECRET', 'GOOGLE CLIENT ID', 'GOOGLE CLIENT SECRET', 'SETLISTFM API KEY']);
  await expect(page.getByText(/webshare|proxy/i)).toHaveCount(0);
  // A page opened before the update still sends the old ones.
  const gone = ['WEBSHARE_PROXY_URL', 'LASTFM_API_KEY'];
  for (const key of gone) {
    const saved = await page.request.patch('/api/settings/global', { data: [{ key, value: 'x', valueType: 'string' }] });
    expect(saved.status(), key).toBe(400);
  }
  expect(await prisma.setting.count({ where: { key: { in: gone } } })).toBe(0);
});

test('the audit log keeps what a deleted user did, under their name', async ({ page, user }) => {
  const stamps = { createdAt: 1_700_000_000, updatedAt: 1_700_000_000 };
  const gone = await prisma.user.create({ data: { username: `gone-${user.username}`, hashedPassword: '', role: 'ADMIN', ...stamps } });
  const key = `UI_GONE_${user.username}`;
  const entry = { userId: gone.id, key, oldValue: null, newValue: '40', createdAt: Math.floor(Date.now() / 1000) };
  // The second as the release before writes it: without the name
  await prisma.settingAuditLog.createMany({ data: [{ ...entry, username: gone.username }, entry] });
  const open = async () => {
    await page.goto('/admin/audit');
    await page.getByLabel('Filter by Setting Key').fill(key);
    await expect(page.getByRole('row').filter({ hasText: key })).toHaveCount(2);
    await expect(page.getByRole('row').filter({ hasText: gone.username })).toHaveCount(2);
  };
  await open();
  expect((await page.request.delete(`/api/admin/users/${gone.id}`)).status()).toBe(200);
  await open();
  await page.getByRole('row').filter({ hasText: key }).first().getByRole('button').click();
  await expect(page.getByText(`${gone.username} (deleted)`)).toBeVisible();
  // The deletion is an entry too, of who did it
  expect(await prisma.settingAuditLog.count({ where: { userId: user.id, username: user.username, newValue: 'DELETED' } })).toBe(1);
});

test('nobody takes the admin role from themselves', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 400/);
  await fewUsers(page, user);
  page.on('dialog', (d) => void d.accept());
  await page.goto('/admin/users');
  await page.getByRole('row').filter({ hasText: user.username }).getByRole('button', { name: 'Change to User' }).click();
  await expect(page.getByText('Cannot change your own role')).toBeVisible();
  expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('ADMIN');
});

test('who is no admin any more, or has no account any more, notices it at once', async ({ page, user, isMobile }) => {
  test.skip(isMobile, 'the same server');
  // What the pages ask for is answered before each change: later, those answers would be errors.
  await page.goto('/admin/users', { waitUntil: 'networkidle' });
  await expect(page).toHaveURL('/admin/users');
  await prisma.user.update({ where: { id: user.id }, data: { role: 'USER' } });
  expect((await page.request.get('/api/admin/users')).status(), 'an admin route').toBe(403);
  await page.goto('/admin/users', { waitUntil: 'networkidle' });
  await expect(page).toHaveURL('/');
  await prisma.user.delete({ where: { id: user.id } });
  expect((await page.request.get('/api/notifications')).status(), 'any other route').toBe(401);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Username')).toBeVisible();
});

test('an audit entry opens with the keyboard', async ({ page, user }) => {
  const name = `UI_TEST_${user.username}`;
  await prisma.settingAuditLog.create({ data: { userId: user.id, key: name, oldValue: null, newValue: '40', createdAt: Math.floor(Date.now() / 1000) } });
  await page.goto('/admin/audit');
  const filter = page.getByLabel('Filter by Setting Key');
  await filter.pressSequentially(name); // letter by letter: the field stays while the list loads
  await expect(filter).toHaveValue(name);
  await expect(page.getByRole('row')).toHaveCount(2); // the headings and the entry
  const entry = page.getByRole('row').filter({ hasText: name });
  await entry.getByRole('button').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Audit Log Details' })).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(2);
  await noSeriousProblems(page);
});
