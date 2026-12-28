/** While the app waits it says so, the same everywhere (#419). Each answer is held back here until the sign has been seen. */
import type { Page, Route } from '@playwright/test';
import type { FlightOffer } from '../lib/trips/tickets';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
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
const progress = (page: Page) => page.getByText('The page is loading.');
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
  await expect(sign).toContainText('0 of 2 airport pairs');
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

for (const [what, tab, url, text] of [
  ['home city', 'user', '**/api/settings/home', 'Loading your home city…'],
  ['limits', 'user', '**/api/settings/trips', 'Loading your limits…'],
  ['passport', 'user', '**/api/settings/visas', 'Loading your passport…'],
  ['Telegram', 'notifications', '**/api/settings/telegram', 'Asking how it is with Telegram…'],
]) {
  test(`settings that take a while show where they will be: ${what}`, async ({ page }) => {
    const letGo = await hold(page, url);
    await page.goto(`/settings?tab=${tab}`);
    const sign = page.getByRole('status').filter({ hasText: text });
    await expect(sign).toBeVisible();
    await noSeriousProblems(page);
    letGo();
    await expect(sign).toHaveCount(0);
  });
}

test('a quick answer brings no sign: it is hidden for a moment', async ({ page }) => {
  await hold(page, '**/api/settings/trips');
  await page.goto('/settings');
  const sign = page.locator('[data-waiting]', { hasText: 'Loading your limits…' }); // no role while it is hidden
  await expect(sign).toBeVisible();
  // Its own clock, set by hand
  const after = (ms: number) => sign.evaluate((el, at) => {
    const [late] = el.getAnimations();
    late.pause();
    late.currentTime = at;
    return getComputedStyle(el).visibility;
  }, ms);
  expect(await after(250)).toBe('hidden');
  expect(await after(1000)).toBe('visible');
});

test('the map says that it loads', async ({ page }) => {
  const letGo = await hold(page, '**/api/map/concerts?*');
  await page.goto('/map');
  const sign = page.getByRole('status').filter({ hasText: 'Loading concerts…' });
  await expect(sign).toBeVisible();
  await expect(page.getByText(/^\d+ concerts found/)).toHaveCount(0);
  letGo();
  await expect(page.getByText('39 concerts found')).toBeAttached();
  await expect(sign).toHaveCount(0);
});

test('a follow that takes a while turns in its button, on the page of an artist and on a card', async ({ page }) => {
  const { id } = await prisma.artist.findUniqueOrThrow({ where: { name: 'Glass Cathedral' }, select: { id: true } });
  const letGo = await hold(page, /\/api\/user-artists/);
  await page.goto('/artists');
  const onCard = page.getByRole('link').filter({ has: page.getByRole('heading', { name: 'Glass Cathedral' }) }).getByRole('button', { name: 'Unfollow' });
  await onCard.click();
  await expect(onCard).toBeDisabled();
  await expect(onCard.locator('.animate-spin')).toBeVisible();

  await page.goto(`/artists/${id}`);
  const button = (name: string) => page.getByRole('main').getByRole('button', { name, exact: true });
  await button('Following').click();
  await expect(button('Following')).toBeDisabled();
  await expect(button('Following').locator('.animate-spin')).toBeVisible();
  letGo();
  await expect(button('Follow')).toBeEnabled();
  await expect(button('Follow').locator('.animate-spin')).toHaveCount(0);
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
