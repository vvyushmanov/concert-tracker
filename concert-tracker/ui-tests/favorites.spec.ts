/** Favorite artists (#15): the hearts on the artist pages. What the filter does with them is in shared-filters.spec.ts. */
import type { Locator, Page } from '@playwright/test';
import { expect, prisma, test } from './fixtures';

const heart = (page: Page, name: string) => page.getByRole('button', { name: `Favorite: ${name}`, exact: true });
/** The names on the cards. */
const cards = (page: Page) => page.getByRole('link').getByRole('heading', { level: 2 });
const which = (page: Page, name: string) => page.getByRole('group', { name: 'Which artists' }).getByRole('button', { name: new RegExp(`^${name}`) });

/** Presses a button and waits until the server has answered. */
async function save(page: Page, button: Locator) {
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/user-artists'));
  await button.click();
  return (await saved).status();
}
const stored = async (user: { id: number }) =>
  (await prisma.userArtist.findMany({ where: { userId: user.id, favorite: true }, select: { artist: { select: { name: true } } } })).map((r) => r.artist.name).sort();

test('a heart on a card marks the artist, and stays where it was pressed', async ({ page, user }) => {
  await page.goto('/artists');
  await expect(heart(page, 'Vow of Salt')).toHaveAttribute('aria-pressed', 'false');
  expect(await save(page, heart(page, 'Vow of Salt'))).toBe(200);
  expect(await save(page, heart(page, 'Pale Harbour'))).toBe(200);
  await expect(page).toHaveURL('/artists'); // the card is a link, the heart is not
  expect(await stored(user)).toEqual(['Pale Harbour', 'Vow of Salt']);

  await which(page, 'Favorites').click();
  await expect(which(page, 'Favorites')).toHaveText('Favorites (2)');
  await expect(cards(page)).toHaveText(['Vow of Salt', 'Pale Harbour']);
  // Without the mark it stays in this view, for a second thought.
  expect(await save(page, heart(page, 'Vow of Salt'))).toBe(200);
  await expect(which(page, 'Favorites')).toHaveText('Favorites (1)');
  await expect(heart(page, 'Vow of Salt')).toHaveAttribute('aria-pressed', 'false');
  await which(page, 'All followed').click();
  await which(page, 'Favorites').click();
  await expect(cards(page)).toHaveText(['Pale Harbour']);
  await page.reload();
  await expect(heart(page, 'Pale Harbour')).toHaveAttribute('aria-pressed', 'true');
});

test('everyone played often enough is marked at once, and Undo takes back exactly these', async ({ page, user }) => {
  await prisma.userArtist.updateMany({ where: { userId: user.id, artist: { name: 'Glass Cathedral' } }, data: { favorite: true } });
  await page.goto('/artists?show=favorites');
  const plays = page.getByLabel('Everyone with at least');
  await expect(plays).toHaveValue('500');
  // Six have that many, one of them is a favorite already.
  await expect(page.getByRole('button', { name: 'Mark 5 artists' })).toBeVisible();
  await plays.fill('');
  await expect(page.getByRole('button', { name: 'Mark 0 artists' })).toBeDisabled();
  await plays.fill('900');
  expect(await save(page, page.getByRole('button', { name: 'Mark 2 artists' }))).toBe(200);
  await expect(which(page, 'Favorites')).toHaveText('Favorites (3)');
  expect(await stored(user)).toEqual(['Ashen Meridian', 'Glass Cathedral', 'Vow of Salt']);

  expect(await save(page, page.getByRole('button', { name: 'Undo' }))).toBe(200);
  await expect(which(page, 'Favorites')).toHaveText('Favorites (1)');
  expect(await stored(user)).toEqual(['Glass Cathedral']);
});

test('a heart that could not be saved goes back, and says so', async ({ page, user, allowErrors }) => {
  allowErrors(/500|Failed to save favorites/);
  await page.goto('/artists');
  await page.route('**/api/user-artists', (route) => route.fulfill({ status: 500, json: { error: 'no' } }));
  expect(await save(page, heart(page, 'Vow of Salt'))).toBe(500);
  await expect(page.getByRole('alert').filter({ hasText: "Couldn't save" })).toBeVisible();
  await expect(heart(page, 'Vow of Salt')).toHaveAttribute('aria-pressed', 'false');
  expect(await stored(user)).toEqual([]);
});

test('on the page of an artist: only for one who is followed, and gone with the follow', async ({ page, user }) => {
  const { id } = await prisma.artist.findUniqueOrThrow({ where: { name: 'Vow of Salt' } });
  await page.goto(`/artists/${id}`);
  expect(await save(page, heart(page, 'Vow of Salt'))).toBe(200);
  await expect(heart(page, 'Vow of Salt')).toHaveAttribute('aria-pressed', 'true');
  expect(await stored(user)).toEqual(['Vow of Salt']);

  await page.getByRole('button', { name: 'Following' }).click();
  await expect(heart(page, 'Vow of Salt')).toBeHidden();
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(heart(page, 'Vow of Salt')).toHaveAttribute('aria-pressed', 'false');
});
