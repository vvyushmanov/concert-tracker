/** While the app waits it says so, the same everywhere (#419). Each answer is held back here until the sign has been seen. */
import type { Page, Route } from '@playwright/test';
import type { FlightOffer } from '../lib/trips/tickets';
import { expect, noSeriousProblems, sideways, test } from './fixtures';
import { flyFrom, savedWith, shows } from './trip-shows';

/** Answers to these stay away until they are let go. */
async function hold(page: Page, url: string | RegExp, isMeant: (route: Route) => boolean = () => true, answer: (route: Route) => Promise<void> = (route) => route.continue()) {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route(url, async (route) => {
    if (!isMeant(route)) return route.fallback();
    await held;
    await answer(route);
  });
  return () => letGo();
}
const progress = (page: Page) => page.getByRole('status').filter({ hasText: 'The page is loading.' });
/** A page somebody goes to, not one fetched beforehand. */
const isVisit = (route: Route) => {
  const headers = route.request().headers();
  return 'rsc' in headers && !('next-router-prefetch' in headers);
};

test('looking for flights says so, and how far it is', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const offer: FlightOffer = { euros: 150, name: null, legs: [['LIS', 'VIE'], ['VIE', 'LIS']].map(([from, to]) => ({ leaves: '12:10', arrives: '16:40', nights: 0, minutes: 210, changes: 0, from, to, lines: [`${from} 1`] })) };
  const letGo = await hold(page, '**/api/trips/flights?**', undefined, (route) => route.fulfill({ json: { offers: [offer] } }));
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const there = page.getByRole('group', { name: 'Choose for Lisbon → Wien' });
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await flyFrom(there, { 'Airports for Wien': 'VIE BTS' });
  const sign = there.getByRole('status').filter({ hasText: 'Looking for flights. This can take a minute.' });
  await expect(sign).toBeVisible();
  await expect(sign).toContainText('0 of 2 pairs of airports looked at.');
  await expect(sign.locator('progress')).toBeVisible();
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
  letGo();
  await expect(there.getByRole('button', { name: /^Choose Flight LIS 1/ }).first()).toBeVisible();
  await expect(there.locator('progress')).toHaveCount(0);
});

test('a plan says that it looks at the timetables', async ({ page, user, allowErrors }) => {
  allowErrors(/ERR_FAILED/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 109 }, Birch: { city: 'Praha', day: 111 } });
  const letGo = await hold(page, '**/api/trips/rides?**', undefined, (route) => route.abort());
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const sign = page.getByRole('status').filter({ hasText: 'Looking at the timetables…' });
  await expect(sign.first()).toBeVisible();
  letGo();
  // Nobody could be asked: then it doesn't go on turning
  await expect(page.getByText('Estimated from the distance').first()).toBeVisible();
  await expect(sign).toHaveCount(0);
});

test('on the way to another page a line shows it', async ({ page, isMobile }) => {
  await page.goto('/');
  const letGo = await hold(page, /\/(calendar|map)(\?|$)/, isVisit);
  const nav = page.getByRole('navigation').filter({ visible: true });
  await nav.getByRole('link', { name: 'Calendar' }).first().click();
  await expect(progress(page)).toBeVisible();
  if (!isMobile) await noSeriousProblems(page);
  // Somebody who changes their mind
  await nav.getByRole('link', { name: 'Map' }).first().click();
  await expect(progress(page)).toBeVisible();
  letGo();
  await expect(page).toHaveURL(/\/map/);
  await expect(page.getByRole('heading', { name: 'Map' })).toBeAttached();
  await expect(progress(page)).toHaveCount(0);
  // Back to a page that is there already
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Concerts', exact: true })).toBeVisible();
  await expect(progress(page)).toHaveCount(0);
});

test('settings that take a while show where they will be', async ({ page }) => {
  const letGo = await hold(page, '**/api/settings/trips');
  await page.goto('/settings');
  const sign = page.getByRole('status').filter({ hasText: 'Loading your limits…' });
  await expect(sign).toBeVisible();
  await noSeriousProblems(page);
  letGo();
  await expect(sign).toHaveCount(0);
});

test.describe('for whoever asked for less motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  test('nothing moves', async ({ page }) => {
    await hold(page, '**/api/settings/trips');
    await page.goto('/settings');
    const sign = page.getByRole('status').filter({ hasText: 'Loading your limits…' });
    await expect(sign).toBeVisible();
    expect(await sign.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations === Infinity).length)).toBe(0);
  });
});
