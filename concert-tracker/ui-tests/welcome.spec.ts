/** The setup of the first sign-in (#198): each step does something, each can be skipped, and it opens once. */
import type { Page } from '@playwright/test';
import { retryWrite } from '../lib/retryWrite';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';

const stamps = { createdAt: 0, updatedAt: 0 };
/** As a new user begins: nothing chosen yet. */
async function begin(user: Account) {
  const where = { userId: user.id };
  // Tests beside this one write to the same tables, and the database may refuse one of them
  await retryWrite(() => prisma.$transaction([
    prisma.userSetting.deleteMany({ where }),
    prisma.userActiveCountry.deleteMany({ where }),
    prisma.userArtist.deleteMany({ where }),
    prisma.userConcert.deleteMany({ where }),
    prisma.userSetting.create({ data: { ...where, key: 'SETUP', value: 'city', valueType: 'string', ...stamps } }),
  ]));
}
const step = (page: Page, title: string) => expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
const CITY = 'Where do you live?';
const COUNTRIES = 'Where would you go to a concert?';
const ARTISTS = 'Whom do you want to see?';
const NEWS = 'Should we tell you about new concerts?';
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

test.beforeEach(({ user }) => begin(user));

test('a new user chooses a city and countries', async ({ page, user, allowErrors }) => {
  allowErrors(/400/); // Neverland
  await page.goto('/');
  await expect(page).toHaveURL('/welcome');
  await step(page, CITY);
  await expect(page.getByText(`Welcome, ${user.username}! Four short questions.`)).toBeVisible();
  await fine(page);
  await page.getByLabel('City name').fill('Lisbon');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('button', { name: 'Lisbon, Portugal' }).click();
  await expect(page.getByText('Saved: Lisbon, Portugal.')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();

  await step(page, COUNTRIES);
  const countries = page.getByRole('region', { name: 'Countries' });
  await expect(countries.getByRole('button').first()).toHaveText('Portugal'); // where they live comes first
  await countries.getByRole('button', { name: 'Germany' }).click();
  await expect(page.getByText('Germany is on your list.')).toBeVisible();
  await countries.getByLabel('Another country').fill('Neverland');
  await countries.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText('No country is called “Neverland”.')).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await step(page, ARTISTS);
  expect(await prisma.userActiveCountry.count({ where: { userId: user.id } })).toBe(1);
});

test('then artists, and sees their concerts', async ({ page, user }) => {
  const germany = await prisma.country.findFirstOrThrow({ where: { name: 'Germany' } });
  await prisma.userActiveCountry.create({ data: { userId: user.id, countryId: germany.id, createdAt: 0 } });
  await prisma.userSetting.updateMany({ where: { userId: user.id, key: 'SETUP' }, data: { value: 'artists' } });
  await page.goto('/');
  await expect(page).toHaveURL('/welcome');
  await step(page, ARTISTS);
  await expect(page.getByText('You follow nobody yet.')).toBeVisible();
  const soon = page.getByRole('region', { name: 'On stage in your countries' });
  const first = soon.getByRole('button').first();
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  const second = soon.getByRole('button').nth(1);
  await second.click();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await second.click(); // not them, after all
  await expect(second).toHaveAttribute('aria-pressed', 'false');
  await page.getByLabel('Follow an artist').fill('Glass Cath');
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Following' })).toBeVisible();
  await expect(page.getByText('You follow 2 artists.')).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Next' }).click();

  await step(page, NEWS);
  await expect(page.getByLabel('Tell me in the app')).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Show my concerts' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Concerts' })).toBeVisible();
  await expect(page.getByText(/^[1-9]\d* upcoming shows?/)).toBeAttached();
});

test('every step can be skipped, and it goes on where it was', async ({ page }) => {
  await page.goto('/');
  await step(page, CITY);
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await step(page, COUNTRIES);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await step(page, ARTISTS);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await step(page, COUNTRIES);
  const stored = page.waitForResponse((r) => r.url().endsWith('/api/settings/setup') && r.request().postData() === '{"step":"artists"}');
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await stored;
  await page.goto('/');
  await step(page, ARTISTS);
  await page.goto('/welcome');
  await page.getByRole('button', { name: 'Skip the setup' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Concerts' })).toBeVisible();

  await page.goto('/welcome'); // over
  await expect(page).toHaveURL('/');
});

test('what has the focus is never under the buttons at the bottom', async ({ page }) => {
  await page.goto('/welcome?step=artists');
  const artists = page.getByRole('region', { name: 'On stage in your countries' }).getByRole('button');
  const bottom = (await page.locator('footer').boundingBox())!.y;
  await artists.first().focus();
  for (let i = 0; i < (await artists.count()); i++) {
    await expect(artists.nth(i)).toBeFocused();
    const box = (await artists.nth(i).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(bottom);
    await page.keyboard.press('Tab');
  }
});

test('Spotify is connected on the way, and shows whom they follow there', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  await fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name: user.username, follows: ['Glass Cathedral', 'Vow of Salt'] }) });
  await page.goto('/welcome?step=artists');
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await step(page, ARTISTS);
  await expect(page.getByText("You didn't allow it on Spotify's page, so nothing was connected.")).toBeVisible();
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Agree' }).click();
  await step(page, ARTISTS);
  const found = page.getByRole('region', { name: /you don't follow yet$/ });
  await found.getByRole('listitem').filter({ hasText: 'Glass Cathedral' }).click();
  await fine(page);
  await page.getByRole('button', { name: 'Follow 1 artist' }).click();
  await expect(page.getByText('You follow 1 more artist now.')).toBeVisible();
  await expect(page.getByText('You follow 1 artist.')).toBeVisible();

  // Ticked and gone on: they are followed all the same, or it says that it didn't work
  await found.getByRole('listitem').filter({ hasText: 'Vow of Salt' }).click();
  await page.route('**/api/spotify/artists', (route) => route.fulfill({ status: 500 }), { times: 1 });
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText("The others didn't work. Try again.")).toBeVisible();
  await step(page, ARTISTS);
  await page.getByRole('button', { name: 'Next' }).click();
  await step(page, NEWS);
  expect(await prisma.userArtist.count({ where: { userId: user.id, artist: { name: { in: ['Glass Cathedral', 'Vow of Salt'] } } } })).toBe(2);
});

test('a link to a concert opens it all the same', async ({ page }) => {
  const { id } = await prisma.concert.findFirstOrThrow({ where: { eventName: { contains: 'Ashen Meridian' } } });
  await page.goto(`/?concert=${id}`);
  await expect(page.getByRole('dialog').first()).toBeVisible();
});
