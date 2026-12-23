/**
 * The home city in the settings (#38): search, pick, change. The geocoder is a stand-in that
 * knows Lisbon only (tests/fake-spotify.ts).
 */
import { expect, prisma, test } from './fixtures';

test('a home city is searched, picked and saved', async ({ page, user }) => {
  await prisma.userSetting.deleteMany({ where: { userId: user.id, key: 'HOME_CITY' } });
  await page.goto('/settings');
  const home = page.getByRole('region', { name: 'Home city' });

  await home.getByLabel('City name').fill('Atlantis');
  await home.getByRole('button', { name: 'Search' }).click();
  await expect(home.getByText('No city found by that name.')).toBeVisible();

  await home.getByLabel('City name').fill('lisbon');
  await home.getByRole('button', { name: 'Search' }).click();
  await expect(home.getByText('One city found. Pick it to save.')).toBeVisible();
  await home.getByRole('list', { name: 'Cities found' }).getByRole('button', { name: 'Lisbon, Portugal' }).click();
  await expect(home.getByText('Saved: Lisbon, Portugal.')).toBeVisible();

  await page.reload();
  await expect(home.getByText('Lisbon, Portugal', { exact: true })).toBeVisible();
  await expect(home.getByRole('button', { name: 'Change' })).toBeVisible();
  const { value } = await prisma.userSetting.findFirstOrThrow({ where: { userId: user.id, key: 'HOME_CITY' } });
  expect(JSON.parse(value)).toMatchObject({ name: 'Lisbon, Portugal', lat: 38.70775, lon: -9.13659 });
});
