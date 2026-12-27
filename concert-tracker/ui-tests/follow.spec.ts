/** Following and unfollowing by hand: the page of an artist, their card on the list, and the search. The hearts are in favorites.spec.ts. */
import type { Page } from '@playwright/test';
import { expect, prisma, test, type Account } from './fixtures';

const FAILED = "That didn't work. Try again.";
const artist = (name: string) => prisma.artist.findUniqueOrThrow({ where: { name }, select: { id: true } });
const followed = (user: Account, name: string) => prisma.userArtist.count({ where: { userId: user.id, artist: { name } } });
const button = (page: Page, name: 'Follow' | 'Following') => page.getByRole('main').getByRole('button', { name, exact: true });
/** What the search has found, with the row for a new artist. */
const results = (page: Page) => page.locator('#follow-search ~ div');
/** One of them, not whoever is still there from the last name that was typed (#376). */
const row = (page: Page, name: string) => results(page).locator('> div').filter({ has: page.getByText(name, { exact: true }) });
const notSaved = (page: Page, name: string) => page.getByRole('alert').filter({ hasText: `${name}: that didn't work. Try again.` });

test('the page of an artist says so when a follow or an unfollow is not saved', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500/);
  const { id } = await artist('Glass Cathedral');
  let down = true;
  await page.route(/\/api\/user-artists/, (route) => (down ? route.fulfill({ status: 500, json: { error: 'down' } }) : route.continue()));
  const alert = page.getByRole('main').getByRole('alert');

  await page.goto(`/artists/${id}`);
  await button(page, 'Following').click();
  await expect(alert).toHaveText(FAILED);
  await expect(button(page, 'Following')).toBeEnabled();
  expect(await followed(user, 'Glass Cathedral')).toBe(1);
  down = false;
  await button(page, 'Following').click();
  await expect(button(page, 'Follow')).toBeEnabled();
  await expect(alert).toHaveCount(0);

  down = true;
  await button(page, 'Follow').click();
  await expect(alert).toHaveText(FAILED);
  await expect(button(page, 'Follow')).toBeEnabled();
  expect(await followed(user, 'Glass Cathedral')).toBe(0);
});

test('a card stays on the list when the unfollow is not saved', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500/);
  await page.goto('/artists');
  await page.route(/\/api\/user-artists/, (route) => route.fulfill({ status: 500, json: { error: 'down' } }));
  const card = page.getByRole('link').filter({ has: page.getByRole('heading', { name: 'Glass Cathedral' }) });
  await card.getByRole('button', { name: 'Unfollow' }).click();
  await expect(card.getByRole('alert')).toHaveText(FAILED);
  await expect(page).toHaveURL('/artists');
  await page.unroute(/\/api\/user-artists/);
  await card.getByRole('button', { name: 'Unfollow' }).click();
  await expect(card).toHaveCount(0);
  expect(await followed(user, 'Glass Cathedral')).toBe(0);
});

test('the search says so when a follow is not saved, and when it found nothing out', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 50[03]/);
  await prisma.userArtist.deleteMany({ where: { userId: user.id, artist: { name: 'Glass Cathedral' } } });
  await page.goto('/artists');
  await page.route(/\/api\/user-artists/, (route) => route.fulfill({ status: 500, json: { error: 'down' } }));
  await page.getByLabel('Follow an artist').fill('Glass Cathedral');
  await row(page, 'Glass Cathedral').getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(notSaved(page, 'Glass Cathedral')).toBeVisible();
  await expect(row(page, 'Glass Cathedral').getByRole('button', { name: 'Follow', exact: true })).toBeEnabled();
  // The next name is typed already: the answer to it doesn't take the news away.
  await page.getByLabel('Follow an artist').fill('Ember');
  await expect(results(page)).toContainText('Ember Protocol');
  await expect(notSaved(page, 'Glass Cathedral')).toBeVisible();
  await page.unroute(/\/api\/user-artists/);
  await page.getByLabel('Follow an artist').fill('Glass Cathedral');
  await row(page, 'Glass Cathedral').getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(row(page, 'Glass Cathedral').getByRole('button', { name: 'Following' })).toBeVisible();
  await expect(notSaved(page, 'Glass Cathedral')).toHaveCount(0);
  expect(await followed(user, 'Glass Cathedral')).toBe(1);

  // Nobody knows whether there is such an artist: it is not offered as a new one.
  await page.route('**/api/artists/search?q=*', (route) => route.fulfill({ status: 503, json: { error: 'down' } }));
  await page.getByLabel('Follow an artist').fill('Glass Cat');
  await expect(results(page)).toHaveText("The search didn't work. Try again.");
});

test('the search shows the answer to what is typed, however late an older one comes', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let answered = () => {};
  const late = new Promise<void>((resolve) => (answered = resolve));
  await page.route('**/api/artists/search?q=Gl', async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
    answered();
  });
  await page.goto('/artists');
  const field = page.getByLabel('Follow an artist');
  const asked = page.waitForRequest((r) => r.url().endsWith('search?q=Gl'));
  await field.fill('Gl');
  await asked;
  await field.fill('Ember');
  await expect(results(page)).toContainText('Ember Protocol');
  const read = page.waitForEvent('requestfinished', (r) => r.url().endsWith('search?q=Gl'));
  release();
  await late;
  await read;
  // The page has drawn what it made of that answer
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(results(page)).toContainText('Ember Protocol');
  await expect(results(page)).not.toContainText('Glass Cathedral');
});
