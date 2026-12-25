/** Artists the user plays a lot on Spotify and doesn't follow (#243): the line over the concerts, and the list on the Artists page. */
import type { Page } from '@playwright/test';
import { expect, goToArtists, noSeriousProblems, prisma, row, sideways, test, type Account } from './fixtures';

/** What they have played in the last days, by artist. */
async function plays(user: { id: number }, times: Record<string, number>) {
  // One a second at most: before those that are there already
  const { _min } = await prisma.spotifyPlay.aggregate({ where: { userId: user.id }, _min: { playedAt: true } });
  let playedAt = _min.playedAt ?? Math.floor(Date.now() / 1000) - 3600;
  const data = Object.entries(times).flatMap(([artistName, n]) =>
    Array.from({ length: n }, () => ({ userId: user.id, playedAt: --playedAt, trackId: 'x', artistName, source: 'file' })));
  await prisma.spotifyPlay.createMany({ data });
}
const line = (page: Page) => page.getByRole('region', { name: 'Artists you play' });
const list = (page: Page) => page.getByRole('region', { name: "You play them, but don't follow them" });
const hint = (page: Page, name: string) => list(page).getByRole('listitem', { name });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};
const followed = (user: Account, name: string) => prisma.userArtist.count({ where: { userId: user.id, artist: { name } } });

const PLAYED = { 'Moth Parade': 142, 'Fever Atlas': 60, 'Drowned Oak': 31, 'Kilometre Zero': 12, 'Second Winter': 9, 'Ashen Meridian': 300 };

test('the line over the concerts leads to the list of them', async ({ page, user }) => {
  await plays(user, PLAYED);
  await page.goto('/');
  await expect(line(page)).toContainText("Moth Parade, Fever Atlas and 2 more have concerts in your countries. You play them on Spotify, but don't follow them.");
  await fine(page);
  await line(page).getByRole('link', { name: 'See them' }).click();
  await expect(list(page)).toBeInViewport();
});

test('the list says how much they play them, and where the next concert is', async ({ page, user }, info) => {
  const phone = info.project.name === 'phone';
  await plays(user, PLAYED);
  await page.goto('/artists');
  await expect(list(page)).toContainText('4 artists from your Spotify with concerts in your countries.');
  // On a phone they are in a row to swipe through
  await expect(list(page).getByRole('listitem')).toHaveCount(phone ? 4 : 3);
  await expect(hint(page, 'Moth Parade')).toContainText('142 plays in 12 months');
  await expect(hint(page, 'Moth Parade').getByRole('link')).toHaveText(/^\d{1,2} \w{3} \d{4}, .+, .+$/);
  if (!phone) await list(page).getByRole('button', { name: 'Show 1 more' }).click();
  await expect(hint(page, 'Kilometre Zero')).toBeVisible();
  await fine(page);
});

test('one of them is followed, another is not suggested again', async ({ page, user }, info) => {
  await plays(user, PLAYED);
  await page.goto('/artists');
  if (info.project.name !== 'phone') await list(page).getByRole('button', { name: 'Show 1 more' }).click();
  await hint(page, 'Kilometre Zero').getByRole('button', { name: 'Follow Kilometre Zero' }).click();
  await expect(hint(page, 'Kilometre Zero')).toContainText('Following');
  await expect(hint(page, 'Kilometre Zero')).toBeFocused();
  expect(await followed(user, 'Kilometre Zero')).toBe(1);
  await hint(page, 'Fever Atlas').getByRole('button', { name: 'Not interested in Fever Atlas' }).click();
  await expect(hint(page, 'Fever Atlas')).toContainText('Not suggested again.');
  await hint(page, 'Drowned Oak').getByRole('button', { name: 'Not interested in Drowned Oak' }).click();
  await hint(page, 'Drowned Oak').getByRole('button', { name: 'Undo' }).click();
  await expect(hint(page, 'Drowned Oak').getByRole('button', { name: 'Follow Drowned Oak' })).toBeVisible();
  await fine(page);
});

test("their answers stay, and the line doesn't come back for those they have seen", async ({ page, user }, info) => {
  await plays(user, PLAYED);
  await page.goto('/');
  await line(page).getByRole('link', { name: 'See them' }).click();
  await hint(page, 'Fever Atlas').getByRole('button', { name: 'Not interested in Fever Atlas' }).click();
  await expect(hint(page, 'Fever Atlas')).toContainText('Not suggested again.');
  await hint(page, 'Drowned Oak').getByRole('button', { name: 'Not interested in Drowned Oak' }).click();
  await hint(page, 'Drowned Oak').getByRole('button', { name: 'Undo' }).click();
  await expect(hint(page, 'Drowned Oak').getByRole('button', { name: 'Follow Drowned Oak' })).toBeVisible();
  if (info.project.name !== 'phone') await list(page).getByRole('button', { name: 'Show 1 more' }).click();
  await hint(page, 'Kilometre Zero').getByRole('button', { name: 'Follow Kilometre Zero' }).click();
  await expect(hint(page, 'Kilometre Zero')).toContainText('Following');
  await hint(page, 'Kilometre Zero').getByRole('link', { name: 'Their concerts' }).click();
  await expect(page.getByRole('heading', { name: 'Kilometre Zero', level: 1 })).toBeVisible();

  // Not in what the browser has kept, either
  await page.goBack();
  await expect(list(page).getByRole('listitem')).toHaveCount(2);
  await expect(hint(page, 'Drowned Oak')).toBeVisible(); // taken back
  await expect(hint(page, 'Fever Atlas')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Concerts', exact: true })).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await page.goto('/artists');
  await expect(list(page).getByRole('listitem')).toHaveCount(2);
  await expect(hint(page, 'Drowned Oak')).toBeVisible();
  await expect(hint(page, 'Fever Atlas')).toHaveCount(0);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Concerts', exact: true })).toBeVisible();
  await expect(line(page)).toHaveCount(0);
});

test('the concert of a hint opens, and is on the list once the artist is followed', async ({ page, user }) => {
  await plays(user, { 'Long Road 01': 20 });
  await page.goto('/artists');
  const next = hint(page, 'Long Road 01').getByRole('link');
  const [, city] = (await next.textContent())!.split(', ');
  await next.click();
  await expect(page.getByRole('heading', { name: 'Two Nights Out' })).toBeVisible();
  await page.goto('/?q=Long+Road');
  await expect(row(page, 'Long Road 01', city)).toHaveCount(0);
  await page.goto('/artists');
  await hint(page, 'Long Road 01').getByRole('button', { name: 'Follow Long Road 01' }).click();
  await expect(hint(page, 'Long Road 01')).toContainText('Following');
  await page.goto('/?q=Long+Road&view=dates');
  await expect(row(page, 'Long Road 01', city).first()).toBeVisible();
});

test('closed, the line comes back only for somebody new', async ({ page, user }) => {
  await plays(user, { 'Moth Parade': 20 });
  await page.goto('/');
  await expect(line(page)).toContainText('Moth Parade has concerts in your countries.');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/hints'));
  await line(page).getByRole('button', { name: 'Close' }).click();
  await expect(line(page)).toHaveCount(0);
  await goToArtists(page);
  await expect(page.getByRole('heading', { name: 'Artists', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Concerts', exact: true })).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  expect((await saved).ok()).toBe(true);
  await plays(user, { 'Fever Atlas': 15 });
  await page.reload();
  await expect(line(page)).toContainText('Fever Atlas has concerts in your countries.');
  await line(page).getByRole('link', { name: 'See when' }).click();
  await expect(list(page).getByRole('listitem')).toHaveCount(2); // closing it was no answer
  // Seen is enough, also for the page the browser has kept
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Concerts', exact: true })).toBeVisible();
  await expect(line(page)).toHaveCount(0);
});

test('the next user of the tab has answers of their own', async ({ page, user, isMobile }) => {
  const next = await prisma.user.create({ data: { username: `${user.username}-next`, hashedPassword: user.hashedPassword, createdAt: user.createdAt, updatedAt: user.updatedAt } });
  for (const who of [user, next]) await plays(who, { 'Moth Parade': 20, 'Fever Atlas': 15 });
  await page.goto('/');
  await line(page).getByRole('link', { name: 'See them' }).click();
  await hint(page, 'Moth Parade').getByRole('button', { name: 'Not interested in Moth Parade' }).click();
  await expect(hint(page, 'Moth Parade')).toContainText('Not suggested again.');

  // Without loading the tab anew
  await page.getByRole('button', { name: isMobile ? 'More' : /^Account: / }).click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByLabel('Username').fill(next.username);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(line(page)).toContainText('Moth Parade and Fever Atlas have concerts in your countries.');
  await line(page).getByRole('link', { name: 'See them' }).click();
  await expect(hint(page, 'Moth Parade').getByRole('button', { name: 'Follow Moth Parade' })).toBeVisible();
});

test('an answer that is not saved says so', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  await plays(user, { 'Moth Parade': 20 });
  await page.goto('/artists');
  await page.route('**/api/user-artists', (route) => route.fulfill({ status: 500, json: {} }));
  await hint(page, 'Moth Parade').getByRole('button', { name: 'Follow Moth Parade' }).click();
  await expect(hint(page, 'Moth Parade').getByRole('alert')).toHaveText("That didn't work. Try again.");
  await fine(page);
  await page.unroute('**/api/user-artists');
  await hint(page, 'Moth Parade').getByRole('button', { name: 'Follow Moth Parade' }).click();
  await expect(hint(page, 'Moth Parade')).toContainText('Following');
  await expect(hint(page, 'Moth Parade').getByRole('alert')).toHaveCount(0);
});

test("whoever has just connected Spotify is told of their top artists there; without it there is nothing", async ({ page, user }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Concerts', exact: true })).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await page.goto('/artists');
  await expect(page.getByRole('heading', { name: 'Your followed artists' })).toBeVisible();
  await expect(list(page)).toHaveCount(0);

  await fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name: user.username, top: ['Ashen Meridian', 'Copper Teeth'], topMonth: ['Moth Parade'] }) });
  await page.goto('/settings?tab=spotify');
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Agree' }).click();
  await expect(page.getByText('Spotify is connected.')).toBeVisible();
  await page.goto('/artists');
  await expect(list(page).getByRole('listitem')).toHaveCount(2); // Ashen Meridian is followed
  for (const name of ['Copper Teeth', 'Moth Parade']) await expect(hint(page, name)).toContainText('One of your top artists on Spotify');
});
