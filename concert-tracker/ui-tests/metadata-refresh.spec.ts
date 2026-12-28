/**
 * How far the refresh of all artists' metadata is, in Global settings (#192). What the server says is made up here:
 * there is one refresh for everybody, and tests/metadata-jobs.test.ts has a real one.
 */
import type { Page } from '@playwright/test';
import type { JobProgress } from '../lib/jobProgress';
import type { RefreshState } from '../lib/metadataJobs';
import { expect, noSeriousProblems, sideways, test } from './fixtures';

test.use({ role: 'ADMIN' });

const NOW = 1_800_000_000;
const MIN = 60;
const RUN = { startedAt: NOW - 50 * MIN, startedBy: 'user', stopsAt: NOW + 130 * MIN, all: true };
const images: JobProgress = { step: 'images', n: 4, steps: 4, done: 1200, of: 5200, found: 312, since: NOW - 30 * MIN };
const LAST = { startedAt: NOW - 200 * MIN, finishedAt: NOW - 70 * MIN, outcome: 'PARTIAL' as const, summary: '12 MBID(s) found', error: 'MusicBrainz: 4 call(s) failed' };

/** The server says this from now on. */
async function server(page: Page, state: Partial<RefreshState>, onPost = () => 202) {
  const nothing: RefreshState = { now: NOW, running: null, last: null, paused: [] };
  const said = { current: { ...nothing, ...state } };
  await page.route('**/api/admin/metadata/refresh', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: onPost(), json: {} }) : route.fulfill({ json: said.current }));
  return (next: Partial<RefreshState>) => { said.current = { ...nothing, ...next }; };
}
const section = (page: Page) => page.getByRole('region', { name: 'Maintenance' });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

test.describe('for whoever asked for less motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  test('the bar of a refresh that gets ready stands still', async ({ page }) => {
    await server(page, { running: { ...RUN, progress: null } });
    await page.goto('/admin/settings');
    const bar = section(page).locator('progress');
    await expect(bar).toBeVisible();
    expect(await bar.evaluate((el) => el.getAnimations().length)).toBe(0);
  });
});

test('a refresh is started, and says how far it is and how it ended', async ({ page }) => {
  await page.clock.install();
  const says = await server(page, {}, () => {
    says({ running: { ...RUN, startedAt: NOW, progress: null } });
    return 202;
  });
  await page.goto('/admin/settings');
  const it = section(page);
  const button = it.getByRole('button');
  await expect(it.getByText('Last refresh')).toHaveCount(0);
  await button.click();
  await expect(it.getByText('Getting ready')).toBeVisible();
  await expect(it.getByText('Started just now. You can leave this page.')).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(button).toHaveText('Refreshing…');

  says({ running: { ...RUN, progress: images } });
  await page.clock.runFor(5_000);
  await expect(it.getByText('Step 4 of 4, looking for images')).toBeVisible();
  await expect(it.getByRole('progressbar', { name: 'This step' })).toHaveAttribute('value', '1200');
  await expect(it.getByText('1,200 of 5,200 artists, 312 found. About 1 h 40 min left.', { exact: true })).toBeVisible();
  await expect(it.getByText('Started 50 min ago.')).toBeVisible();
  await fine(page);

  says({ running: { ...RUN, progress: { ...images, done: 5199 } } });
  await page.clock.runFor(5_000);
  await expect(it.getByText('5,199 of 5,200 artists, 312 found. About 1 s left.', { exact: true })).toBeVisible();

  says({ last: { ...LAST, finishedAt: NOW - 10, startedAt: NOW - 36 * MIN - 10 } });
  await page.clock.runFor(5_000);
  await expect(it.getByText('Last refresh: Partly done just now, took 36 min')).toBeVisible();
  await expect(it.getByText('12 MBID(s) found')).toBeVisible();
  await expect(it.getByText('MusicBrainz: 4 call(s) failed')).toBeVisible();
  await expect(button).toBeEnabled();
  await fine(page);
});

test('it shows one that the server has started, and what a restart has ended', async ({ page }) => {
  await page.clock.install();
  const says = await server(page, { last: { ...LAST, outcome: 'INTERRUPTED', finishedAt: null, summary: null, error: null } });
  await page.goto('/admin/settings');
  const it = section(page);
  await expect(it.getByText('Last refresh: Interrupted by a restart of the server, started 3 h 20 min ago. What it found is kept: the next one goes on from there.')).toBeVisible();
  await fine(page);

  // Nobody has touched the page: it asks now and then
  says({ running: { ...RUN, startedBy: 'schedule', progress: { ...images, step: 'mbids', n: 1, done: 0, of: 0, found: 0 } } });
  await page.clock.runFor(30_000);
  await expect(it.getByText('Step 1 of 4, looking for artists on MusicBrainz')).toBeVisible();
  await expect(it.getByRole('progressbar')).not.toHaveAttribute('value');
  await expect(it.getByText('Started by the server 50 min ago.')).toBeVisible();
  await expect(it.getByRole('button')).toBeDisabled();

  // More than it can do before its deadline
  says({ running: { ...RUN, all: false, progress: { ...images, n: 3, done: 400 } } });
  await page.clock.runFor(5_000);
  await expect(it.getByText('About 6 h left in this step. It will be stopped in 2 h 10 min, and the next one goes on from there.')).toBeVisible();
  await expect(it.getByText('For one artist or one user only.')).toBeVisible();
  await fine(page);
});

test('a refresh that can not be started says so, and one at work is shown', async ({ page, allowErrors }) => {
  allowErrors(/Failed to load resource/);
  let status = 500;
  const says = await server(page, { last: LAST }, () => {
    if (status === 409) says({ running: { ...RUN, startedBy: 'schedule', progress: images } });
    return status;
  });
  await page.goto('/admin/settings');
  const it = section(page);
  await it.getByRole('button').click();
  await expect(it.getByRole('alert')).toHaveText("The refresh couldn't be started. Try again.");
  status = 409;
  await it.getByRole('button').click();
  await expect(it.getByText('Step 4 of 4, looking for images')).toBeVisible();
  await expect(it.getByRole('alert')).toHaveCount(0);
});

test('it says who is paused and until when', async ({ page }) => {
  await page.clock.install();
  const paused = [{ name: 'Spotify', until: Date.UTC(2027, 0, 15, 12, 30) / 1000, reason: '1 failure(s) in a row, last: its quota is used up' }];
  const says = await server(page, { last: LAST, paused });
  await page.goto('/admin/settings');
  const it = section(page);
  const when = await page.evaluate((until) => new Date(until * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), paused[0].until);
  expect(when).toContain('15 Jan');
  const text = `Spotify is paused until ${when} (1 failure(s) in a row, last: its quota is used up). What only Spotify has comes with a refresh after that.`;
  await expect(it.getByText(text)).toBeVisible();
  await expect(it.getByRole('button')).toBeEnabled(); // the others can be asked
  await fine(page);
  says({ running: { ...RUN, progress: images }, paused });
  await page.clock.runFor(30_000);
  await expect(it.getByText('Step 4 of 4, looking for images')).toBeVisible();
  await expect(it.getByText(text)).toBeVisible();
  says({ last: LAST });
  await page.clock.runFor(5_000);
  await expect(it.getByText('is paused until')).toHaveCount(0);
});

test('newer photos from Spotify are asked for only when somebody wants them', async ({ page }) => {
  const sent: unknown[] = [];
  await server(page, { last: LAST });
  page.on('request', (request) => { if (request.method() === 'POST' && request.url().endsWith('/api/admin/metadata/refresh')) sent.push(request.postDataJSON()); });
  await page.goto('/admin/settings');
  const it = section(page);
  const newer = it.getByRole('checkbox', { name: /^Also ask for newer versions of the photos from Spotify/ });
  await expect(newer).not.toBeChecked();
  await it.getByRole('button').click();
  await expect.poll(() => sent).toEqual([{ newerPhotos: false }]);
  await expect(it.getByRole('button')).toBeEnabled();
  await newer.check();
  await it.getByRole('button').click();
  await expect.poll(() => sent).toEqual([{ newerPhotos: false }, { newerPhotos: true }]);
  await expect(newer).not.toBeChecked(); // once
  await fine(page);
});
