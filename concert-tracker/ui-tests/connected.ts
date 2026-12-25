/**
 * Google and Spotify, connected the way people go, only without its pages: for tests that begin
 * after it. The pages are tested in accounts.spec.ts, google-calendar.spec.ts,
 * drive-backup.spec.ts and spotify.spec.ts.
 */
import type { Page } from '@playwright/test';
import { expect, prisma, type Account } from './fixtures';

/** Where a request is sent on to. */
async function sentTo(page: Page, url: string): Promise<URL> {
  const answer = await page.request.get(url, { maxRedirects: 0 });
  return new URL(answer.headers().location, answer.url());
}

/** As the account of the user's name there; tests/fake-spotify.ts says what it has. */
export async function connectSpotify(page: Page, user: Account) {
  const asked = (await sentTo(page, '/api/spotify/connect')).searchParams;
  const said = new URLSearchParams({ state: asked.get('state')!, code: user.username });
  const back = await sentTo(page, `${asked.get('redirect_uri')}?${said}`);
  expect(back.searchParams.get('spotify'), 'Spotify is connected').toBe('connected');
}

/** The way to Google's page and back, with its boxes ticked. How it ended. */
async function agreeAtGoogle(page: Page, user: Account, to: 'calendar' | 'drive'): Promise<string | null> {
  const agree = await sentTo(page, `/api/google/connect?to=${to}`);
  agree.pathname = '/agree';
  for (const [name, value] of Object.entries({ account: user.username, offline: '1', [to]: 'on' })) agree.searchParams.set(name, value);
  return (await sentTo(page, (await sentTo(page, agree.href)).href)).searchParams.get('google');
}

/** With the calendar "Concerts", and in it all that they are Going to. */
export async function connectCalendar(page: Page, user: Account) {
  expect(await agreeAtGoogle(page, user, 'calendar'), 'the calendar is on').toBe('connected');
  await expect.poll(() => prisma.googleCalendar.findUnique({ where: { userId: user.id }, select: { state: true, checkedAt: true } }), 'all is in it')
    .toEqual({ state: 'ok', checkedAt: expect.any(Number) });
}

/** With a copy of their backup on Google Drive. */
export async function connectDrive(page: Page, user: Account) {
  expect(await agreeAtGoogle(page, user, 'drive'), 'the copies are on').toBe('connected');
  await expect.poll(() => prisma.driveBackup.findUnique({ where: { userId: user.id }, select: { state: true, checkedAt: true } }), 'the first one is there')
    .toEqual({ state: 'ok', checkedAt: expect.any(Number) });
}
