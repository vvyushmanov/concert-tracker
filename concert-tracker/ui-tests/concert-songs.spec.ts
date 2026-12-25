/** The songs of a concert (#17) and the playlist of them (#182). Spotify is tests/fake-spotify.ts; what setlist.fm said is stored here. */
import type { Page } from '@playwright/test';
import { concertDay, serverToday } from '../lib/concertDates';
import { connect as keep, SCOPES } from '../lib/spotify/account';
import { idOf } from '../tests/fake-spotify';
import { expect, noSeriousProblems, opener, panel, prisma, sideways, test } from './fixtures';

const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);
const has = (what: object) => fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify(what) });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

/** Three days ago, and what setlist.fm said of it. */
const lastAt = serverToday() - 3 * DAY;
const last = concertDay(lastAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
const played = ({ id, mbid }: { id: number; mbid: string | null }, nextAt = now() + 7 * DAY) => prisma.artistSetlist.create({ data: {
  artistId: id, mbid: mbid!, nextAt, checkedAt: now(), shows: 5, lastSongs: 2, lastAt, lastPlace: 'Riga, Latvia', lastUrl: 'https://www.setlist.fm/setlist/a-band.html', songs: JSON.stringify([['Opener', 5], ['Closer', 4], ['Now and Then', 2]]),
} });

/** A concert in ten days of an artist the user follows and one they don't. Nobody has looked up their songs yet. */
async function concertOf(user: { id: number; username: string }) {
  const at = now();
  const like = await prisma.concert.findFirstOrThrow({ select: { cityMappingId: true, countryId: true } });
  const make = (name: string) => prisma.artist.create({ data: { name: `${user.username} ${name}`, mbid: `${user.username} ${name}`, spotifyId: idOf(`${user.username} ${name}`), createdAt: at, updatedAt: at } });
  const [band, support] = [await make('Band'), await make('Support')];
  await prisma.userArtist.create({ data: { userId: user.id, artistId: band.id, playcount: 1, createdAt: at, updatedAt: at } });
  const day = serverToday() + 10 * DAY;
  const { id } = await prisma.concert.create({ data: {
    ...like, eventName: `${user.username} Night`, eventUrl: `https://example.org/${user.username}`, dateStart: day, dateEnd: day, venue: 'A Hall', performers: JSON.stringify([band.name, support.name]), ticketLinks: '[]', createdAt: at, updatedAt: at,
    artists: { create: [band, support].map((a, i) => ({ artistId: a.id, isPrimary: i === 0, createdAt: at })) },
  } });
  return { id, artist: band, band: band.name, support: support.name };
}

/** Connected, as the app does it once Spotify has said yes (the way there: spotify.spec.ts). */
async function connect({ id, username: name }: { id: number; username: string }) {
  const refresh = `refresh:${name}:0`;
  await has({ name, refresh });
  expect(await keep(id, { accountId: `acc-${name}`, name, refresh, scopes: SCOPES })).toBe(true);
}

/** A concert whose songs are known, and a Spotify that has them, of both performers. */
async function withSongs(user: { id: number; username: string }) {
  const concert = await concertOf(user);
  const { artist, band, support } = concert;
  await played(artist);
  await has({ name: user.username, catalog: [`${band}: Opener`, `${band}: Closer`, `${band}: Now and Then`, `${support}: Hit`] });
  await connect(user);
  return concert;
}

for (const [where, open] of [['the panel', (id: number) => `/?concert=${id}`], ['the page', (id: number) => `/concerts/${id}`]] as const) {
  test(`${where}: songs to expect`, async ({ page, user }) => {
    const { id, artist, band } = await concertOf(user);
    await played(artist);
    await page.goto(open(id));
    const songs = page.getByRole('region', { name: 'Songs to expect' });
    await expect(songs.getByText(new RegExp(`2 songs on ${last} \\d+ in Riga, Latvia`))).toBeVisible();
    await expect(songs.getByText('Opener')).toBeHidden();
    await songs.getByText(band, { exact: true }).click();
    await expect(songs.getByRole('listitem')).toHaveText(['Opener (5 of 5 shows)', 'Closer (4 of 5 shows)', 'Now and Then (2 of 5 shows)']);
    await expect(songs.getByRole('link', { name: `${band} on setlist.fm` })).toHaveAttribute('href', 'https://www.setlist.fm/setlist/a-band.html');
    await fine(page);
    await songs.getByRole('link', { name: 'Connect Spotify to make a playlist' }).click();
    await expect(page).toHaveURL(/\/settings\?tab=spotify/);
  });

  test(`${where}: a playlist of them`, async ({ page, user }) => {
    const { id } = await withSongs(user);
    await page.goto(open(id));
    const songs = page.getByRole('region', { name: 'Songs to expect' });
    await songs.getByRole('button', { name: 'Make a playlist on Spotify' }).click();
    await expect(songs.getByText(/^3 songs in your playlist, last changed on .*\. When they start to play other songs, it follows\.$/)).toBeVisible();
    await expect(songs.getByRole('link', { name: 'Open the playlist' })).toHaveAttribute('href', /^https:\/\/open\.spotify\.com\/playlist\/made/);
    await songs.getByRole('checkbox', { name: 'Of all 2 performers, not only the one I follow' }).check();
    await songs.getByRole('button', { name: 'Update it now' }).click();
    await expect(songs.getByText(/^4 songs in your playlist/)).toBeVisible();
    await fine(page);
  });

  test(`${where}: the playlist is still there on the next visit`, async ({ page, user }) => {
    const { id } = await withSongs(user);
    // As the button makes it, and "of all performers" after it
    for (const everybody of [false, true]) expect((await page.request.post(`/api/concerts/${id}/playlist`, { data: { everybody } })).ok()).toBe(true);
    await page.goto(open(id));
    const songs = page.getByRole('region', { name: 'Songs to expect' });
    await expect(songs.getByText(/^4 songs in your playlist/)).toBeVisible();
    await expect(songs.getByRole('checkbox', { name: 'Of all 2 performers, not only the one I follow' })).toBeChecked();
    await expect(songs.getByRole('link', { name: 'Open the playlist' })).toHaveAttribute('href', /^https:\/\/open\.spotify\.com\/playlist\/made/);
  });
}

test('a playlist that was deleted on Spotify can be made anew', async ({ page, user }) => {
  const { id, artist, band, support } = await concertOf(user);
  await played(artist);
  await has({ name: user.username, catalog: [`${band}: Opener`, `${support}: Hit`] });
  await connect(user);
  const at = now();
  await prisma.concertPlaylist.create({ data: { userId: user.id, concertId: id, spotifyId: 'x', everybody: true, songs: 4, basis: 'x', gone: true, createdAt: at, updatedAt: at } });
  await page.goto(`/concerts/${id}`);
  const songs = page.getByRole('region', { name: 'Songs to expect' });
  await expect(songs.getByText('You deleted the playlist of this concert on Spotify.')).toBeVisible();
  await expect(songs.getByRole('link', { name: 'Open the playlist' })).toHaveCount(0);
  await songs.getByRole('button', { name: 'Make a new one' }).click();
  await expect(songs.getByText(/^2 songs in your playlist/)).toBeVisible();
});

test('a concert opened from the list has them, and says so while they are looked up', async ({ page, user }) => {
  const { id, artist, band } = await concertOf(user);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`**/api/concerts/${id}/songs?ask=1`, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/?q=${encodeURIComponent(band)}`);
  await opener(page.getByRole('main')).click();
  const songs = panel(page).getByRole('region', { name: 'Songs to expect' });
  await expect(songs.getByRole('status')).toHaveText('Looking up what they have played lately…');
  await expect(songs.getByRole('link', { name: 'Connect Spotify to make a playlist' })).toBeVisible(); // doesn't wait for them
  await fine(page);
  await played(artist);
  answer();
  await expect(songs.getByText(band, { exact: true })).toBeVisible();
  await expect(songs.getByRole('status')).toHaveCount(0);

  // Nobody has written down what they play
  await prisma.artistSetlist.deleteMany({ where: { artistId: artist.id } });
  await page.reload();
  await expect(panel(page).getByRole('region', { name: 'Songs for the way there' })).toBeVisible();
  await expect(songs).toHaveCount(0);
});

test('songs older than a week are there while newer ones are looked up, and stay when there is no answer', async ({ page, user, allowErrors }) => {
  allowErrors(/Failed to load resource/);
  const { id, artist, band } = await concertOf(user);
  await played(artist, now() - 60);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`**/api/concerts/${id}/songs?ask=1`, async (route) => {
    await held;
    await route.fulfill({ status: 500, json: {} });
  });
  await page.goto(`/?concert=${id}`);
  const songs = panel(page).getByRole('region', { name: 'Songs to expect' });
  await expect(songs.getByRole('status')).toHaveText('Looking up what they have played lately…');
  await expect(songs.getByText(band, { exact: true })).toBeVisible();
  answer();
  await expect(songs.getByRole('status')).toHaveCount(0);
  await expect(songs.getByText(band, { exact: true })).toBeVisible();
});

test('a playlist that can not be made says why', async ({ page, user, allowErrors }) => {
  allowErrors(/422|Failed to load resource/);
  const { id, artist } = await concertOf(user);
  await played(artist);
  await has({ name: user.username });
  await connect(user);
  await page.goto(`/concerts/${id}`);
  await page.getByRole('button', { name: 'Make a playlist on Spotify' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Spotify has none of their songs.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the playlist' })).toHaveCount(0);

  // Over: nothing to prepare for
  await prisma.concert.update({ where: { id }, data: { dateStart: serverToday() - DAY, dateEnd: serverToday() - DAY } });
  const songs = page.waitForResponse(`**/api/concerts/${id}/songs`);
  await page.reload();
  expect((await (await songs).json()).setlists).toEqual([]);
  await expect(page.getByText('Personal Notes')).toBeVisible();
  await expect(page.getByText('Songs to expect')).toHaveCount(0);
});

/** An older connection, which may not make playlists, and a playlist whose last look at failed. */
async function failed(user: { id: number; username: string }) {
  const { id, artist } = await concertOf(user);
  await played(artist);
  const at = now();
  await prisma.spotifyAccount.create({ data: { userId: user.id, name: user.username, refreshToken: 'x', scopes: 'user-read-recently-played', connectedAt: at, nextAt: at + DAY, checkedAt: at, createdAt: at, updatedAt: at } });
  await prisma.concertPlaylist.create({ data: { userId: user.id, concertId: id, spotifyId: 'x', everybody: false, songs: 3, basis: 'x', problem: 'HTTP 503', nextAt: at + DAY, createdAt: at, updatedAt: at } });
  return id;
}

test('an older connection, and a playlist that could not be looked at', async ({ page, user }) => {
  const id = await failed(user);
  await page.goto(`/concerts/${id}`);
  await expect(page.getByText('The last look at it failed: HTTP 503. It stays as it is until you connect again.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the playlist' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Update it now' })).toHaveCount(0);
  await fine(page);
  await prisma.spotifyAccount.update({ where: { userId: user.id }, data: { scopes: SCOPES } });
  await page.reload();
  await expect(page.getByText('The last look at it failed: HTTP 503. The app tries again by itself.')).toBeVisible();
  await prisma.spotifyAccount.update({ where: { userId: user.id }, data: { state: 'ended' } });
  await page.reload();
  await expect(page.getByText('It stays as it is until you connect again.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Connect Spotify to make a playlist' })).toBeVisible();
  await prisma.spotifyAccount.update({ where: { userId: user.id }, data: { state: 'ok', scopes: 'user-read-recently-played' } });
  await page.reload();
  await page.getByRole('link', { name: 'Connect Spotify again to make a playlist' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=spotify/);
});

test('once the concert is over, the playlist stays, and what failed is no news', async ({ page, user }) => {
  const id = await failed(user);
  await prisma.concert.update({ where: { id }, data: { dateStart: serverToday() - DAY, dateEnd: serverToday() - DAY } });
  await page.goto(`/concerts/${id}`);
  await expect(page.getByRole('link', { name: 'Open the playlist' })).toBeVisible();
  await expect(page.getByText('The last look at it failed')).toHaveCount(0);
});
