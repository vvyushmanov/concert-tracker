/** Spotify in the settings (#165). Its server, with the page where people agree, is tests/fake-spotify.ts. */
import type { Page } from '@playwright/test';
import { concertId, expect, noSeriousProblems, prisma, sideways, test } from './fixtures';

const now = () => Math.floor(Date.now() / 1000);
const HOUR = 3_600;
const DAY = 24 * HOUR;
const settings = (page: Page) => page.goto('/settings?tab=spotify');
const listened = (name: string, artists: string[], more: object = {}) =>
  fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name, ...more, plays: artists.map((artist, i) => ({ artist, at: now() - (i + 1) * HOUR })) }) });
const plays = async (page: Page, artist: string) => {
  await page.goto(`/artists/${(await prisma.artist.findUniqueOrThrow({ where: { name: artist } })).id}`);
  return page.getByText(/all-time plays$/);
};
/** An account as an earlier connection has left it. */
const account = (userId: number, data: object = {}) => {
  const at = now() - 2 * DAY;
  return prisma.spotifyAccount.create({ data: { userId, name: 'Ann Lee', refreshToken: 'x', scopes: 'user-read-recently-played', connectedAt: at, nextAt: now() + DAY, checkedAt: at, createdAt: at, updatedAt: at, ...data } });
};
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

test('Spotify is connected, and its plays are counted', async ({ page, user }) => {
  await listened(user.username, ['Saint Voltage', 'Saint Voltage', 'Nobody Follows Them']);
  await settings(page);
  await fine(page);
  // The last tab is on the screen, also on a phone
  await expect(page.getByRole('button', { name: 'Privacy' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  // Over there
  await expect(page.getByRole('heading', { name: /^Allow user-read-recently-played .*playlist-modify-private\?$/ })).toBeVisible();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Agree' }).click();
  // And back
  await expect(page.getByRole('status').filter({ hasText: 'Spotify is connected.' })).toBeVisible();
  await expect(page.getByText(`Connected: ${user.username}`)).toBeVisible();
  await expect(page.getByText(/^3 plays since \d/)).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Privacy' }).click();
  await expect(page).toHaveURL('/settings?tab=privacy');
  await page.getByRole('button', { name: 'Spotify', exact: true }).click();
  await expect(page.getByText(`Connected: ${user.username}`)).toBeVisible();
  await expect(page.getByText('Spotify is connected.')).toHaveCount(0);

  await expect(await plays(page, 'Saint Voltage')).toHaveText('412 all-time plays');
  await settings(page);
  const count = page.getByRole('checkbox', { name: 'Count what I listen to' });
  await count.click();
  await expect(count).not.toBeChecked();
  await expect(count).toBeEnabled();
  expect((await prisma.spotifyAccount.findUniqueOrThrow({ where: { userId: user.id } })).collectPlays).toBe(false);
  await count.click();
  await expect(count).toBeChecked();
  await expect(count).toBeEnabled();
});

test('Spotify is disconnected, with or without its plays', async ({ page, user }) => {
  await listened(user.username, ['Saint Voltage', 'Saint Voltage', 'Nobody Follows Them']);
  await settings(page);
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Agree' }).click();
  await expect(page.getByText(/^3 plays since \d/)).toBeVisible();

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await fine(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByRole('button', { name: 'Keep the plays' }).click();
  await expect(page.getByText(/^Not connected\. 3 plays since .* are kept and still counted\.$/)).toBeVisible();
  await expect(await plays(page, 'Saint Voltage')).toHaveText('412 all-time plays');
  await settings(page);
  await page.getByRole('button', { name: 'Delete the plays' }).click();
  await expect(page.getByText(/^Not connected/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Connect Spotify' })).toBeVisible();
  expect(await prisma.spotifyPlay.count({ where: { userId: user.id } })).toBe(0);
  await expect(await plays(page, 'Saint Voltage')).toHaveText('410 all-time plays');
});

test('every list is sorted by the sum, and who is followed later brings their plays along', async ({ page, user }) => {
  // The first of them has 1840 plays from before.
  const lullaby = await prisma.artist.findUniqueOrThrow({ where: { name: 'Iron Lullaby' } });
  await prisma.userArtist.update({ where: { userId_artistId: { userId: user.id, artistId: lullaby.id } }, data: { playcount: 1830 } });
  await page.goto('/?sort=playcount');
  await expect(page.getByRole('article').first()).toContainText('Ashen Meridian');
  await listened(user.username, [...Array(48).fill('Iron Lullaby'), 'Copper Teeth', 'Copper Teeth']);
  await settings(page);
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Agree' }).click();
  await expect(page.getByText(/^50 plays since \d/)).toBeVisible();

  await page.goto('/artists');
  await page.getByLabel('Sort By').selectOption('playcount');
  await expect(page.getByText('1,878 all-time plays')).toBeVisible();
  const names = await page.getByRole('heading', { level: 2 }).allTextContents();
  expect(names.filter((name) => ['Iron Lullaby', 'Ashen Meridian'].includes(name))).toEqual(['Iron Lullaby', 'Ashen Meridian']);

  await page.goto('/?sort=playcount');
  await expect(page.getByRole('article').first()).toContainText('Iron Lullaby');
  const concert = await (await page.request.get(`/api/concerts/${await concertId('Kilometre Zero', 'Sofia')}`)).json();
  expect(concert.artists.find((a: { artistId: number }) => a.artistId === lullaby.id).artist.playcount).toBe(1878);

  await expect(await plays(page, 'Copper Teeth')).toHaveText('0 all-time plays');
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(page.getByText('2 all-time plays')).toBeVisible();
});

test('an account the app may not use is refused, and that is said', async ({ page, user }) => {
  await listened(user.username, [], { refused: true });
  await settings(page);
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Agree' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Spotify refused the connection.' })).toBeVisible();
  await fine(page);
  expect(await prisma.spotifyAccount.count({ where: { userId: user.id } })).toBe(0);
});

test('a no on their page, and an answer nobody asked for, connect nothing', async ({ page, user }) => {
  await settings(page);
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "You didn't allow it on Spotify's page" })).toBeVisible();
  await fine(page);
  // A link somebody else made: their account must not become this user's.
  await page.goto('/api/spotify/callback?code=somebody&state=1.made-up');
  await expect(page.getByRole('alert').filter({ hasText: "Connecting didn't work. Try again." })).toBeVisible();
  await page.goto('/settings?tab=spotify&spotify=toString');
  await expect(page.getByRole('link', { name: 'Connect Spotify' })).toBeVisible();
  expect(await prisma.spotifyAccount.count({ where: { userId: user.id } })).toBe(0);
});

test('what is wrong with the connection is said', async ({ page, user }) => {
  await account(user.id, { state: 'ended', problem: 'HTTP 400 (invalid_grant)' });
  await settings(page);
  await expect(page.getByRole('alert').filter({ hasText: 'The connection is over' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Connect again' })).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await fine(page);

  const change = (data: object) => prisma.spotifyAccount.update({ where: { userId: user.id }, data });
  await change({ state: 'refused', problem: 'HTTP 403 (User not registered)', gapFrom: now() - DAY, gapTo: now() - HOUR });
  await page.reload();
  const alert = page.getByRole('alert').filter({ hasText: 'Spotify gives out nothing at the moment.' });
  await expect(alert).toContainText('HTTP 403 (User not registered)');
  await expect(page.getByText(/^Some plays between .* may be missing/)).toBeVisible();
  await fine(page);

  await change({ state: 'retry', problem: 'timeout', gapFrom: null, gapTo: null });
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: "Spotify didn't answer the last time." })).toBeVisible();
  await expect(page.getByText(/may be missing/)).toHaveCount(0);

  await change({ state: 'ok', problem: null, connectedAt: now() - 170 * DAY });
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'Spotify ends this connection on' })).toBeVisible();
  await fine(page);
});

test('a message about the connection leads to it', async ({ page, user }) => {
  await prisma.notification.create({ data: { userId: user.id, type: 'SPOTIFY', message: 'Spotify is no longer connected.', createdAt: now() } });
  // Also from another tab of the same page
  await settings(page);
  await page.getByRole('button', { name: 'Countries' }).click();
  await expect(page.getByRole('heading', { name: 'What you listen to on Spotify' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await page.getByRole('button', { name: /^Spotify is no longer connected\./ }).click();
  await expect(page).toHaveURL('/settings?tab=spotify');
  await expect(page.getByRole('heading', { name: 'What you listen to on Spotify' })).toBeVisible();
});

test('a server without a Spotify app says so, and a bad connection too', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500/);
  await account(user.id);
  let broken = '';
  let available = false;
  await page.route('**/api/settings/spotify', async (route) => {
    if (route.request().method() === broken) return route.fulfill({ status: 500, json: {} });
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...(await answer.json()), available } });
  });
  await settings(page);
  await expect(page.getByText("Spotify isn't set up on this server.")).toBeVisible();
  await expect(page.getByRole('link', { name: /^Connect/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await fine(page);

  available = true;
  broken = 'PATCH';
  await page.reload();
  const count = page.getByRole('checkbox', { name: 'Count what I listen to' });
  await count.click();
  await expect(page.getByRole('alert').filter({ hasText: "Couldn't save that. Try again." })).toBeVisible();
  await expect(count).toBeChecked();
  broken = 'GET';
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: "Couldn't ask for the state of Spotify." })).toBeVisible();
});
