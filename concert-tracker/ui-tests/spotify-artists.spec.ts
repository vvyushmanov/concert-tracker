/** Artists from the user's Spotify (#179): the page to pick them, and the switches in the settings. Spotify is tests/fake-spotify.ts. */
import type { Page } from '@playwright/test';
import { connectSpotify } from './connected';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';

// Each of these looks at several pages with axe. On a busy machine that alone takes much of the 30 s a test has,
// whatever the app does (#248). How long the app may take is said for each step: 7 s for an expect,
// and these, which would wait as long as the whole test otherwise.
test.describe.configure({ timeout: 120_000 });
test.use({ actionTimeout: 15_000, navigationTimeout: 30_000 });

const has = (name: string, what: object) => fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name, ...what }) });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};
const follows = (userId: number, name: string) => prisma.userArtist.findFirst({ where: { userId, artist: { name } } });

/** What the user has on Spotify. Ashen Meridian they follow here, too. */
const stranger = (user: Account) => `${user.username} Stranger`;
const library = (user: Account) => has(user.username, {
  follows: ['Ashen Meridian', 'Copper Teeth', stranger(user)],
  liked: [...Array(55).fill('Moth Parade'), 'Second Winter', 'Copper Teeth'],
  playlists: [{ id: 'roadroadroadroadroadro', name: 'On the road', songs: ['Fever Atlas', 'Fever Atlas'] }],
});
const item = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name });

test('artists are read from what Spotify knows, one source after the other', async ({ page, user }) => {
  await library(user);
  await page.goto('/settings?tab=spotify');
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Agree' }).click();
  await expect(page.getByText('Spotify is connected.')).toBeVisible();
  await page.getByRole('link', { name: 'Add artists from Spotify' }).click();
  await expect(page.getByRole('heading', { name: 'Artists from Spotify' })).toBeVisible();

  await page.getByRole('button', { name: 'Artists I follow' }).click();
  await expect(page.getByRole('heading', { name: "2 artists you don't follow yet" })).toBeVisible();
  await expect(page.getByText('1 more you follow already.')).toBeVisible(); // Ashen Meridian
  await page.getByRole('button', { name: 'Liked songs' }).click();
  await expect(page.getByRole('heading', { name: "4 artists you don't follow yet" })).toBeVisible();
  await page.getByRole('button', { name: 'A playlist…' }).click();
  await page.getByRole('combobox', { name: 'A playlist' }).selectOption({ label: 'On the road (2)' });
  await expect(page.getByRole('heading', { name: "5 artists you don't follow yet" })).toBeVisible();
  await expect(item(page, 'Copper Teeth')).toContainText('followed there · 1 liked song');
  await expect(item(page, 'Moth Parade')).toContainText('55 liked songs');
  await expect(item(page, 'Moth Parade')).toContainText(/\d+ concerts? coming up/);
  await expect(item(page, 'Fever Atlas')).toContainText('2 songs in On the road');
  await fine(page);
});

test('they are picked and followed', async ({ page, user }) => {
  await library(user);
  await connectSpotify(page, user);
  await page.goto('/artists/spotify');
  await expect(page.getByRole('heading', { name: 'Artists from Spotify' })).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Artists I follow' }).click();
  await expect(page.getByRole('heading', { name: "2 artists you don't follow yet" })).toBeVisible();
  await page.getByRole('button', { name: 'Liked songs' }).click();
  await expect(page.getByRole('heading', { name: "4 artists you don't follow yet" })).toBeVisible();

  // Nobody is followed before it is said
  await expect(page.getByRole('button', { name: 'Pick artists to follow' })).toBeDisabled();
  await page.getByLabel('At least this many songs or plays').fill('2');
  await expect(item(page, 'Second Winter')).toHaveCount(0);
  await expect(item(page, stranger(user))).toBeVisible(); // followed there: the number is about songs
  await page.getByLabel('Only with concerts in my countries').check();
  await expect(item(page, stranger(user))).toHaveCount(0);
  await page.getByLabel('Only with concerts in my countries').uncheck();
  await page.getByLabel('Search').fill('teeth');
  await expect(page.getByRole('listitem').filter({ has: page.getByRole('checkbox') })).toHaveCount(1);
  await item(page, 'Copper Teeth').getByRole('checkbox').check();
  await page.getByLabel('Search').fill('');
  await item(page, stranger(user)).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Follow 2 artists' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'You follow 2 more artists now.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: "2 artists you don't follow yet" })).toBeVisible();
  expect((await follows(user.id, 'Copper Teeth'))?.viaSpotify).toBe(true);
  expect(await follows(user.id, stranger(user))).not.toBeNull();
});

test('those taken from Spotify can go with it', async ({ page, user }) => {
  await library(user);
  await connectSpotify(page, user);
  const at = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: at, updatedAt: at };
  const taken = [await prisma.artist.findUniqueOrThrow({ where: { name: 'Copper Teeth' } }), await prisma.artist.create({ data: { name: stranger(user), ...stamps } })];
  await prisma.userArtist.createMany({ data: taken.map((a) => ({ userId: user.id, artistId: a.id, playcount: 0, viaSpotify: true, ...stamps })) });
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
  expect(await follows(user.id, stranger(user))).toBeNull();
  expect(await follows(user.id, 'Ashen Meridian')).not.toBeNull();
});

test('a source that fails says so, keeps what it has, and goes on from there', async ({ page, user, allowErrors }) => {
  allowErrors(/503/);
  await has(user.username, { follows: ['Copper Teeth'], liked: [...Array(50).fill('Moth Parade'), ...Array(10).fill('Second Winter')] });
  await connectSpotify(page, user);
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

for (const order of [['Liked songs', 'Saved albums', 'Whom I listened to'], ['Whom I listened to', 'Saved albums', 'Liked songs']]) {
  test(`two artists with one name are two rows: ${order.join(', ')}`, async ({ page, user }) => {
    const name = `${user.username} Ghost`;
    const both = `${user.username} Twin`;
    const id = (what: string) => `${what}${user.username}`.replace(/\W/g, '').padStart(22, '0').slice(-22);
    // One Ghost is ours, on Spotify there is another. Of the Twins we have neither.
    await prisma.artist.create({ data: { name, spotifyId: id('a') } });
    await prisma.spotifyPlay.create({ data: { userId: user.id, playedAt: 1_700_000_000, trackId: 'local', artistName: name, source: 'api' } });
    await connectSpotify(page, user);
    await page.goto('/artists/spotify');
    const image = 'https://i.scdn.co/image/other';
    const item = (what: string, called: string, standing = 'new') => ({ id: what && id(what), name: called, image: what === 'b' ? image : null, count: 1, standing, concerts: 0 });
    await page.route(/\/api\/spotify\/artists\?source=(liked|albums|plays)/, async (route) => {
      const source = new URL(route.request().url()).searchParams.get('source');
      const items = source === 'liked' ? [item('b', name, 'namesake'), item('c', both)] : source === 'albums' ? [item('a', name), item('d', both)] : [item('', name)];
      await route.fulfill({ json: { items, next: null, total: items.length } });
    });
    for (const source of order) {
      await page.getByRole('button', { name: source }).click();
      await expect(page.getByRole('button', { name: source })).toBeDisabled();
    }
    await expect(page.getByText(`Can't be followed here, because another artist has the same name: ${name}.`)).toBeVisible();
    const rows = page.getByRole('listitem').filter({ has: page.getByRole('checkbox') });
    const ghost = rows.filter({ hasText: name });
    await expect(ghost).toHaveCount(1);
    await expect(ghost).toContainText('1 saved album');
    await expect(ghost).not.toContainText('liked');
    await expect(ghost.locator('img')).toHaveCount(0); // the other one's
    await expect(rows.filter({ hasText: both })).toHaveCount(2);
    await ghost.getByRole('checkbox').check();
    await rows.filter({ hasText: both }).filter({ hasText: 'saved album' }).getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Follow 2 artists' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'You follow 2 more artists now.' })).toBeVisible();
    await expect(rows).toHaveCount(0);
    await expect(page.getByText(`the same name: ${[name, both].join(', ')}.`)).toBeVisible();
    expect((await prisma.artist.findUniqueOrThrow({ where: { name: both } })).spotifyId).toBe(id('d'));
  });
}

test('a long list is picked at once, and what fails can be tried again', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  const many = Array.from({ length: 230 }, (_, i) => `${user.username} Band ${i}`);
  const namesake = `${user.username} Ghost`;
  await prisma.artist.create({ data: { name: namesake, spotifyId: user.username.padStart(22, '0').replace(/-/g, '0').slice(-22) } });
  await has(user.username, { follows: many, liked: [namesake] });
  await connectSpotify(page, user);
  await page.goto('/artists/spotify');
  await page.getByRole('button', { name: 'Liked songs' }).click();
  await expect(page.getByText(`Can't be followed here, because another artist has the same name: ${namesake}.`)).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Artists I follow' }).click();
  // Spotify gives them 50 at a time: five requests, one after another
  await expect(page.getByRole('heading', { name: "230 artists you don't follow yet" })).toBeVisible({ timeout: 5 * 7_000 });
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
  await connectSpotify(page, user);
  await page.goto('/settings?tab=spotify');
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
