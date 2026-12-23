/** Artists from the user's Spotify (#179): the page to pick them, and the switches in the settings. Spotify is tests/fake-spotify.ts. */
import type { Page } from '@playwright/test';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';

const has = (name: string, what: object) => fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name, ...what }) });
const connect = async (page: Page, name: string) => {
  await page.goto('/settings?tab=spotify');
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByLabel('Account').fill(name);
  await page.getByRole('button', { name: 'Agree' }).click();
  await expect(page.getByText('Spotify is connected.')).toBeVisible();
};
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};
const follows = (userId: number, name: string) => prisma.userArtist.findFirst({ where: { userId, artist: { name } } });

test('artists are picked from what Spotify knows, and followed', async ({ page, user }) => {
  const stranger = `${user.username} Stranger`;
  await has(user.username, {
    follows: ['Ashen Meridian', 'Copper Teeth', stranger],
    liked: [...Array(55).fill('Moth Parade'), 'Second Winter', 'Copper Teeth'],
    playlists: [{ id: 'roadroadroadroadroadro', name: 'On the road', songs: ['Fever Atlas', 'Fever Atlas'] }],
  });
  await connect(page, user.username);
  await page.getByRole('link', { name: 'Add artists from Spotify' }).click();
  await expect(page.getByRole('heading', { name: 'Artists from Spotify' })).toBeVisible();
  await fine(page);

  await page.getByRole('button', { name: 'Artists I follow' }).click();
  await expect(page.getByRole('heading', { name: "2 artists you don't follow yet" })).toBeVisible();
  await expect(page.getByText('1 more you follow already.')).toBeVisible(); // Ashen Meridian
  await page.getByRole('button', { name: 'Liked songs' }).click();
  await expect(page.getByRole('heading', { name: "4 artists you don't follow yet" })).toBeVisible();
  await page.getByRole('button', { name: 'A playlist…' }).click();
  await page.getByRole('combobox', { name: 'A playlist' }).selectOption({ label: 'On the road (2)' });
  await expect(page.getByRole('heading', { name: "5 artists you don't follow yet" })).toBeVisible();
  const item = (name: string) => page.getByRole('listitem').filter({ hasText: name });
  await expect(item('Copper Teeth')).toContainText('followed there · 1 liked song');
  await expect(item('Moth Parade')).toContainText('55 liked songs');
  await expect(item('Moth Parade')).toContainText(/\d+ concerts? coming up/);
  await expect(item('Fever Atlas')).toContainText('2 songs in On the road');
  await fine(page);

  // Nobody is followed before it is said
  await expect(page.getByRole('button', { name: 'Pick artists to follow' })).toBeDisabled();
  await page.getByLabel('At least this many songs or plays').fill('2');
  await expect(item('Second Winter')).toHaveCount(0);
  await expect(item(stranger)).toBeVisible(); // followed there: the number is about songs
  await page.getByLabel('Only with concerts in my countries').check();
  await expect(item(stranger)).toHaveCount(0);
  await page.getByLabel('Only with concerts in my countries').uncheck();
  await page.getByLabel('Search').fill('teeth');
  await expect(page.getByRole('listitem').filter({ has: page.getByRole('checkbox') })).toHaveCount(1);
  await item('Copper Teeth').getByRole('checkbox').check();
  await page.getByLabel('Search').fill('');
  await item(stranger).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Follow 2 artists' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'You follow 2 more artists now.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: "3 artists you don't follow yet" })).toBeVisible();
  expect((await follows(user.id, 'Copper Teeth'))?.viaSpotify).toBe(true);
  expect(await follows(user.id, stranger)).not.toBeNull();

  // And they can go with the rest
  await page.goto('/settings?tab=spotify');
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByLabel(/also unfollow the 2 artists I took from Spotify/).check();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByLabel(/also unfollow the 2 artists/)).not.toBeChecked(); // asked anew each time
  await page.getByLabel(/also unfollow the 2 artists I took from Spotify/).check();
  await fine(page);
  await page.getByRole('button', { name: 'Delete and unfollow' }).click();
  await expect(page.getByRole('link', { name: 'Connect Spotify' })).toBeVisible();
  expect(await follows(user.id, 'Copper Teeth')).toBeNull();
  expect(await follows(user.id, 'Ashen Meridian')).not.toBeNull();
});

test('a source that fails says so, keeps what it has, and goes on from there', async ({ page, user, allowErrors }) => {
  allowErrors(/503/);
  await has(user.username, { follows: ['Copper Teeth'], liked: [...Array(50).fill('Moth Parade'), ...Array(10).fill('Second Winter')] });
  await connect(page, user.username);
  await page.goto('/artists/spotify');
  let busy = true;
  await page.route(/source=liked&cursor=50/, (route) => (busy ? route.fulfill({ status: 503, json: { error: 'retry', detail: 'HTTP 429', afterSeconds: 600 } }) : route.continue()));
  await page.getByRole('button', { name: 'Liked songs' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "Liked songs: Spotify didn't answer (HTTP 429). Try again in 10 minutes." })).toBeVisible();
  await expect(page.getByRole('heading', { name: "1 artist you don't follow yet" })).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Artists I follow' }).click(); // another one is not held up
  await expect(page.getByRole('heading', { name: "2 artists you don't follow yet" })).toBeVisible();
  busy = false;
  await page.getByRole('button', { name: 'Liked songs' }).click();
  await expect(page.getByRole('heading', { name: "3 artists you don't follow yet" })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Moth Parade' })).toContainText('50 liked songs'); // not read twice
});

for (const [first, second] of [['Liked songs', 'Saved albums'], ['Saved albums', 'Liked songs']]) {
  test(`of two artists with one name the one we have can be followed: ${first} before ${second}`, async ({ page, user }) => {
    const name = `${user.username} Ghost`;
    // Spotify has both under the same name; ours is the one of the saved albums
    const [ours, other] = ['a', 'b'].map((c) => user.username.replace(/\W/g, '').padStart(22, c).slice(-22));
    await prisma.artist.create({ data: { name, spotifyId: ours } });
    await connect(page, user.username);
    await page.goto('/artists/spotify');
    await page.route(/\/api\/spotify\/artists\?source=(liked|albums)/, async (route) => {
      const mine = route.request().url().includes('albums');
      await route.fulfill({ json: { items: [{ id: mine ? ours : other, name, image: null, count: 1, standing: mine ? 'new' : 'namesake', concerts: 0 }], next: null, total: 1 } });
    });
    await page.getByRole('button', { name: first }).click();
    await expect(page.getByRole('button', { name: first })).toBeDisabled();
    await page.getByRole('button', { name: second }).click();
    await expect(page.getByRole('heading', { name: "1 artist you don't follow yet" })).toBeVisible();
    await expect(page.getByText(/Can't be followed here/)).toHaveCount(0);
    await page.getByRole('listitem').filter({ hasText: name }).getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Follow 1 artist' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'You follow 1 more artist now.' })).toBeVisible();
  });
}

test('a long list is picked at once, and what fails can be tried again', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  const many = Array.from({ length: 230 }, (_, i) => `${user.username} Band ${i}`);
  const namesake = `${user.username} Ghost`;
  await prisma.artist.create({ data: { name: namesake, spotifyId: user.username.padStart(22, '0').replace(/-/g, '0').slice(-22) } });
  await has(user.username, { follows: many, liked: [namesake] });
  await connect(page, user.username);
  await page.goto('/artists/spotify');
  await page.getByRole('button', { name: 'Liked songs' }).click();
  await expect(page.getByText(`Can't be followed here, because another artist has the same name: ${namesake}.`)).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Artists I follow' }).click();
  await expect(page.getByRole('heading', { name: "230 artists you don't follow yet" })).toBeVisible();
  const boxes = page.getByRole('listitem').filter({ has: page.getByRole('checkbox') });
  await expect(boxes).toHaveCount(100);
  await page.getByRole('button', { name: 'Show 100 more' }).click();
  await expect(boxes).toHaveCount(200);
  await expect(page.getByRole('button', { name: 'Show 30 more' })).toBeVisible();
  await page.getByLabel('All 230 in this list').check(); // also those not shown yet
  let posts = 0;
  await page.route('**/api/spotify/artists', (route) => (++posts === 2 ? route.fulfill({ status: 500 }) : route.continue()));
  await page.getByRole('button', { name: 'Follow 230 artists' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "You follow 200 more artists now. The others didn't work. Try again." })).toBeVisible();
  await page.getByRole('button', { name: 'Follow 30 artists' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'You follow 30 more artists now.' })).toBeVisible();
  expect(await prisma.userArtist.count({ where: { userId: user.id, viaSpotify: true } })).toBe(230);
});

test('the two lists are kept in step, each way with its own switch', async ({ page, user }) => {
  const ashen = await prisma.artist.findUniqueOrThrow({ where: { name: 'Ashen Meridian' } });
  await has(user.username, { follows: ['Copper Teeth'] });
  await connect(page, user.username);
  const push = page.getByRole('checkbox', { name: 'Follow on Spotify whom I follow here' });
  await push.click();
  await expect(page.getByText('Follow up to 2 artists on Spotify now?')).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(push).not.toBeChecked();
  expect(await prisma.spotifyFollow.count({ where: { userId: user.id } })).toBe(0);
  await push.click();
  await page.getByRole('button', { name: 'Follow them there' }).click();
  await expect(push).toBeChecked();
  await expect(page.getByText(/^Lists compared: /)).toBeVisible();
  await fine(page);
  expect(await prisma.spotifyFollow.count({ where: { userId: user.id, spotifyId: ashen.spotifyId! } })).toBe(1);
  await page.getByRole('checkbox', { name: 'Follow here whom I start to follow on Spotify' }).click();
  await expect(page.getByRole('checkbox', { name: 'Follow here whom I start to follow on Spotify' })).toBeChecked();
  expect(await follows(user.id, 'Copper Teeth')).toBeNull(); // was there before: for the user to pick
  await prisma.spotifyAccount.update({ where: { userId: user.id }, data: { followsProblem: 'HTTP 500' } });
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: "The two lists couldn't be compared: HTTP 500. The app tries again tomorrow." })).toBeVisible();
  await fine(page);
});

test('who connected before is asked to connect again, and only loses the new things', async ({ page, user }) => {
  const at = Math.floor(Date.now() / 1000);
  await prisma.spotifyAccount.create({ data: { userId: user.id, name: 'Ann Lee', refreshToken: 'x', scopes: 'user-read-recently-played', connectedAt: at, nextAt: at + 86_400, checkedAt: at, createdAt: at, updatedAt: at } });
  await page.goto('/settings?tab=spotify');
  await expect(page.getByText(/^Connect again to add artists from Spotify/)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Count what I listen to' })).toBeChecked();
  await expect(page.getByRole('checkbox')).toHaveCount(1);
  await fine(page);
  await page.goto('/artists');
  await page.getByRole('link', { name: 'Add from Spotify' }).click();
  await expect(page.getByRole('link', { name: 'Connect again' })).toBeVisible();
});
