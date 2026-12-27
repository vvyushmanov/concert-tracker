/** Loading the user's own history file from Spotify in the settings (#180). What it may hold: tests/spotify-history-file.test.ts. */
import type { Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';

const DAY = 86_400_000;
const entry = (daysAgo: number, artist: string | null, i: number, more: object = {}) => ({
  ts: new Date(Date.now() - daysAgo * DAY + i * 300_000).toISOString().replace(/\.\d+Z/, 'Z'), platform: 'a phone', ms_played: 180_000, conn_country: 'GE', ip_addr: '192.0.2.7',
  master_metadata_track_name: artist && 'A song', master_metadata_album_artist_name: artist, spotify_track_uri: artist && `spotify:track:${String(i).padStart(22, '0')}`, ...more,
});
const songs = (n: number, daysAgo: number, artist: string) => Array.from({ length: n }, (_, i) => entry(daysAgo, artist, i));
const zip = (entries: object[]) => ({
  name: 'my_spotify_data.zip', mimeType: 'application/zip',
  buffer: Buffer.from(zipSync({ 'Spotify Extended Streaming History/Streaming_History_Audio_2024-2026_0.json': strToU8(JSON.stringify(entries)) })),
});
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};
const choose = (page: Page) => page.getByLabel('History file from Spotify');

test('the history file is counted, and only plays leave the browser', async ({ page, user }) => {
  await page.goto('/settings?tab=spotify');
  await expect(page.getByRole('heading', { name: 'Your whole history' })).toBeVisible();
  await expect(page.getByRole('link', { name: "Spotify's privacy page" })).toBeVisible();
  await fine(page);

  const sent: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/spotify/history')) sent.push(r.postData() ?? ''); });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose the file' }).click();
  await (await chooser).setFiles(zip([
    ...songs(7000, 500, 'Ashen Meridian'), ...songs(3, 2, 'Glass Cathedral'),
    entry(3, 'Glass Cathedral', 9, { ms_played: 4000 }), entry(3, null, 10, { episode_name: 'A talk' }),
  ]));
  await expect(page.getByRole('status')).toContainText(/^7,003 plays from .* loaded\. Not counted: 1 song played for less than 30 seconds and 1 podcast, audiobook or other entry\.$/);
  await expect(page.getByText(/^From your file, everything from .* is counted\./)).toBeVisible();
  await expect(page.getByText(/^Not connected\. 7,003 plays since .* are kept and still counted\.$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load a newer file' })).toBeVisible();
  await expect(page.getByText("To get one, ask for “Extended streaming history” on Spotify's privacy page again. It arrives by email within 30 days.")).toBeVisible();
  await expect(page.getByRole('link', { name: "Spotify's privacy page" })).toHaveAttribute('href', 'https://www.spotify.com/account/privacy/');
  await fine(page);
  expect(sent.length).toBe(3); // two parts and the end
  expect(sent.join()).toContain('Glass Cathedral');
  expect(sent.join()).not.toMatch(/192\.0\.2\.7|a phone|GE|A song/);
  const follow = await prisma.userArtist.findFirstOrThrow({ where: { userId: user.id, artist: { name: 'Ashen Meridian' } } });
  expect(follow.playcount + follow.extraPlays).toBeGreaterThanOrEqual(7000);

  // Whom they listened to can be followed, without any connection
  await page.goto('/artists/spotify');
  await page.getByRole('button', { name: 'Whom I listened to' }).click();
  await expect(page.getByText(/you follow already/)).toBeVisible();

  await page.goto('/settings?tab=spotify');
  await page.getByRole('button', { name: 'Delete the plays' }).click();
  await expect(page.getByRole('button', { name: 'Choose the file' })).toBeVisible();
  expect(await prisma.spotifyPlay.count({ where: { userId: user.id } })).toBe(0);
});

test('the Artists page leads to the history file until one is loaded', async ({ page, user }) => {
  const offer = page.getByRole('link', { name: 'Load your whole history' });
  await page.goto('/artists');
  await expect(page.getByLabel('Search Artists')).toBeVisible();
  await expect(offer).toBeHidden(); // they don't use Spotify

  const now = Math.floor(Date.now() / 1000);
  await prisma.spotifyAccount.create({ data: { userId: user.id, name: 'Ann', refreshToken: 'x', scopes: '', connectedAt: now, nextAt: now + 86_400, createdAt: now, updatedAt: now } });
  await page.reload();
  await expect(offer).toBeVisible();
  await expect(page.getByText('403 plays (12 months)')).toBeVisible(); // Glass Cathedral, by Last.fm
  await fine(page);
  await offer.click();
  await expect(page).toHaveURL('/settings?tab=spotify#history');
  await expect(page.getByRole('heading', { name: 'Your whole history' })).toBeInViewport();
  await expect(page.getByRole('link', { name: "Spotify's privacy page" })).toBeInViewport();

  await choose(page).setInputFiles(zip(songs(500, 2, 'Glass Cathedral')));
  await expect(page.getByRole('status')).toContainText('500 plays from');
  await page.goBack();
  await expect(page.getByText('500 plays (12 months)')).toBeVisible();
  await expect(offer).toBeHidden();

  // It is there for who follows nobody yet, too: whom they listened to is whom to follow
  await prisma.spotifyFileRange.deleteMany({ where: { userId: user.id } });
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  await page.goto('/artists');
  await expect(page.getByRole('heading', { name: "You're not following any artists yet" })).toBeVisible();
  await expect(offer).toBeVisible();
  await fine(page);
});

test('a page older than the app says what to do', async ({ page, allowErrors }) => {
  allowErrors(/Failed to load resource|ChunkLoadError|Loading chunk/);
  await page.goto('/settings?tab=spotify');
  await expect(page.getByRole('button', { name: 'Choose the file' })).toBeVisible();
  // The code that reads the file is loaded now, and after a new release it is gone
  await page.route('**/_next/static/chunks/**/*.js', (route) => route.abort());
  await choose(page).setInputFiles(zip(songs(1, 2, 'Glass Cathedral')));
  await expect(page.getByRole('alert').filter({ hasText: 'Reload the page and choose the same file again' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose the file' })).toBeVisible();
});

test('a wrong file and a broken connection say what to do', async ({ page, user, allowErrors }) => {
  allowErrors(/400/);
  await page.goto('/settings?tab=spotify');
  await expect(page.getByRole('button', { name: 'Choose the file' })).toBeVisible();
  await choose(page).setInputFiles({ name: 'StreamingHistory_music_0.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([{ endTime: '2026-01-01 10:00', artistName: 'X', trackName: 'Y', msPlayed: 60000 }])) });
  await expect(page.getByRole('alert').filter({ hasText: 'That is the short history from "Account data"' })).toBeVisible();
  await fine(page);

  let broken = true;
  await page.route('**/api/spotify/history', (route) => (broken && route.request().postData()?.includes('Glass Cathedral') ? route.fulfill({ status: 400, json: {} }) : route.continue()));
  const file = zip([...songs(6000, 500, 'Ashen Meridian'), ...songs(2, 2, 'Glass Cathedral')]);
  await choose(page).setInputFiles(file);
  await expect(page.getByRole('alert').filter({ hasText: 'It broke off. What was stored is right. Reload the page and choose the same file again to load the rest.' })).toBeVisible();
  expect(await prisma.spotifyPlay.count({ where: { userId: user.id } })).toBe(5000);
  broken = false;
  await choose(page).setInputFiles(file);
  await expect(page.getByRole('status')).toContainText('6,002 plays from');
  expect(await prisma.spotifyPlay.count({ where: { userId: user.id } })).toBe(6002);
});

test('an artist whom Spotify writes differently gets the plays of the file', async ({ page, user }) => {
  const [here, there, spotifyId] = [`Король ${user.username}`, `Korol ${user.username}`, `0${String(user.id).padStart(21, '0')}`];
  await fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name: user.username, names: { [spotifyId]: there } }) });
  const now = Math.floor(Date.now() / 1000);
  await prisma.artist.create({ data: { name: here, spotifyId, spotifyIdSource: 'musicbrainz', userStats: { create: { userId: user.id, createdAt: now, updatedAt: now } } } });
  await page.goto('/settings?tab=spotify');
  await expect(page.getByRole('button', { name: 'Choose the file' })).toBeVisible();
  await choose(page).setInputFiles(zip([...songs(4, 500, there), ...songs(3, 2, there)]));
  await expect(page.getByRole('status')).toContainText('7 plays from');

  await page.goto('/artists');
  await page.getByRole('button', { name: /^All followed/ }).click();
  await page.getByLabel('Search Artists').fill(here);
  await expect(page.getByText('3 plays (12 months)')).toBeVisible();
  await expect(page.getByText('7 all-time plays')).toBeVisible();
});
