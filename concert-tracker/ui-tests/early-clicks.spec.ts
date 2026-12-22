import { expect, mark, opener, panel, row, test } from './fixtures';
import type { Page } from '@playwright/test';

/** Opens the list as a slow connection does: there to look at, its scripts still on their way. */
async function openWithoutScripts(page: Page, url = '/') {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/_next/static/chunks/**', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(url, { waitUntil: 'commit' });
  return () => release();
}

const menu = (page: Page, isMobile: boolean) => page.getByRole('button', { name: isMobile ? 'More' : /^Account: / });

test('a menu clicked before the page works opens once it does', async ({ page, isMobile }) => {
  const release = await openWithoutScripts(page);
  await menu(page, isMobile).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toHaveCount(0);
  release();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
});

test('so does a concert, and only the last click counts', async ({ page, isMobile }) => {
  const release = await openWithoutScripts(page);
  await menu(page, isMobile).click();
  await opener(row(page, 'Saint Voltage', 'Berlin')).click();
  release();
  await expect(mark(panel(page), 'Going')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log out' })).toHaveCount(0);
});

test('a menu clicked while the page is just coming to life stays open', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the menu under the account button is on wide screens only');
  // React has the buttons a little before the page's effects run. Links watch whether they
  // are on the screen, from an effect: here is a click right at that moment.
  await page.addInitScript(() => {
    const { observe } = IntersectionObserver.prototype;
    IntersectionObserver.prototype.observe = function (el) {
      IntersectionObserver.prototype.observe = observe;
      observe.call(this, el);
      queueMicrotask(() => document.querySelector<HTMLElement>('button[aria-label^="Account: "]')!.click());
    };
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
});

test.describe('signed out', () => {
  test.use({ signedIn: false });

  test('a sign-in sent before the page works waits for it', async ({ page, user }) => {
    const release = await openWithoutScripts(page, '/login');
    const addresses: string[] = [];
    page.on('request', (r) => addresses.push(r.url()));
    await page.getByLabel('Username').fill(user.username);
    await page.getByLabel('Password').fill(user.password);
    await page.getByLabel('Password').press('Enter');
    release();
    await expect(page.getByRole('heading', { level: 1, name: 'Concerts' })).toBeVisible();
    expect(addresses.filter((url) => url.includes(user.password)), 'the password in an address').toEqual([]);
  });
});
