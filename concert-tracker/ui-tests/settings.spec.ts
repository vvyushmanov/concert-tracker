/**
 * The settings: the privacy switch (#233), and that nothing asks for Last.fm any more (#77). The other
 * tabs have files of their own: home-city, new-concerts, telegram, spotify, accounts, countries.
 */
import { expect, prisma, test } from './fixtures';

test('the privacy switch is as it was saved', async ({ page, user }) => {
  await page.goto('/settings?tab=privacy');
  const hide = page.getByRole('checkbox', { name: 'Hide all my concerts from friends on map' });
  const save = async () => {
    await page.getByRole('button', { name: 'Save Privacy Settings' }).click();
    await expect(page.getByText('Privacy settings saved successfully.')).toBeVisible();
    await page.reload();
  };
  await expect(hide).not.toBeChecked();
  await page.locator('label', { has: hide }).click(); // the box itself is hidden behind its picture
  await save();
  await expect(hide).toBeChecked();
  await page.locator('label', { has: hide }).click();
  await save();
  await expect(hide).not.toBeChecked();

  // A page opened before the update still sends the old ones.
  const saved = await page.request.patch('/api/settings/user', { data: [{ key: 'MIN_PLAYCOUNT', value: '40', valueType: 'int' }] });
  expect(saved.status()).toBe(400);
  expect(await prisma.userSetting.count({ where: { userId: user.id, key: 'MIN_PLAYCOUNT' } })).toBe(0);
});

test('a change is not called saved once the session is over', async ({ page, user, context, allowErrors }) => {
  allowErrors(/status of 401|Failed to save privacy settings/);
  await page.goto('/settings?tab=privacy');
  const hide = page.getByRole('checkbox', { name: 'Hide all my concerts from friends on map' });
  await expect(hide).not.toBeChecked();
  await page.waitForLoadState('networkidle'); // every answer renews the cookie
  await context.clearCookies();
  await page.locator('label', { has: hide }).click();
  await page.getByRole('button', { name: 'Save Privacy Settings' }).click();
  await expect(page.getByText('Failed to save privacy settings')).toBeVisible();
  await expect(page.getByText('Privacy settings saved successfully.')).toHaveCount(0);
  expect(await prisma.userSetting.count({ where: { userId: user.id, key: 'MAP_PRIVACY_GLOBAL', value: 'true' } })).toBe(0);
});

test('a privacy switch that could not be loaded is not saved as off', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500|Failed to fetch settings/);
  const key = { userId: user.id, key: 'MAP_PRIVACY_GLOBAL' };
  const now = Math.floor(Date.now() / 1000);
  await prisma.userSetting.deleteMany({ where: key });
  await prisma.userSetting.create({ data: { ...key, value: 'true', valueType: 'bool', createdAt: now, updatedAt: now } });
  await page.route('**/api/settings/user', (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { error: 'down' } }) : route.continue()));
  await page.goto('/settings?tab=privacy');
  await expect(page.getByText('Failed to load privacy settings')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save Privacy Settings' })).toHaveCount(0);

  await page.unroute('**/api/settings/user');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('checkbox', { name: 'Hide all my concerts from friends on map' })).toBeChecked();
  await expect(page.getByText('Failed to load privacy settings')).toHaveCount(0);
});

test('nothing asks for a Last.fm account', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByRole('region', { name: 'Home city' })).toBeVisible();
  await expect(page.getByRole('main').getByText(/last\.?fm|playcount/i)).toHaveCount(0);

  await page.goto('/artists');
  await expect(page.getByRole('link', { name: 'Add from Spotify' })).toBeVisible();
  await expect(page.getByRole('main').getByText(/last\.?fm/i)).toHaveCount(0);
});
