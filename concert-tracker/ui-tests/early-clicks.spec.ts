import { readFileSync } from 'node:fs';
import { expect, mark, opener, panel, row, test } from './fixtures';
import type { Page } from '@playwright/test';

/**
 * Opens a page as a slow connection does: there to look at, its scripts still on their way.
 * Or only the page's own: then React runs and has the clicks, but can't make the buttons work.
 */
async function openWithoutScripts(page: Page, url = '/', scripts: string | ((url: URL) => boolean) = '**/_next/static/chunks/**/*.js') {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(scripts, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(url, { waitUntil: 'commit' });
  return () => release();
}

/** The scripts each page of the build under test starts with. The page's own are those that not every page has. */
const pages: string[][] = JSON.parse(readFileSync('.next/diagnostics/route-bundle-stats.json', 'utf8')).map((r: { firstLoadChunkPaths: string[] }) => r.firstLoadChunkPaths);
const PAGE_ONLY = ({ pathname }: URL) => ((having) => having > 0 && having < pages.length)(pages.filter((p) => p.includes(pathname.replace('/_next/', '.next/'))).length);
/** React listens to the document by now, and waits for the page's script. */
const reactRuns = (page: Page) => page.waitForFunction(() => Object.keys(document).some((k) => k.startsWith('_reactListening')));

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

test('a click while React waits for the page counts too', async ({ page, isMobile }) => {
  const release = await openWithoutScripts(page, '/', PAGE_ONLY);
  await reactRuns(page);
  await menu(page, isMobile).click();
  await opener(row(page, 'Saint Voltage', 'Berlin')).click();
  release();
  await expect(mark(panel(page), 'Going')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log out' })).toHaveCount(0);
});

test('a friend request sent before the page works is sent', async ({ page, allowErrors }) => {
  allowErrors(/404/);
  const release = await openWithoutScripts(page, '/friends');
  await page.getByPlaceholder('Enter username').fill('nobody-of-that-name');
  await page.getByPlaceholder('Enter username').press('Enter');
  const asked = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/friends'));
  release();
  expect((await asked).postDataJSON()).toEqual({ username: 'nobody-of-that-name' });
});

for (const [when, scripts] of [['before the page works', undefined], ['while React waits for the page', PAGE_ONLY]] as const) test(`text typed ${when} is searched for (#199)`, async ({ page }) => {
  const release = await openWithoutScripts(page, '/', scripts);
  if (scripts) await reactRuns(page);
  const search = page.getByRole('combobox', { name: 'Search' });
  await search.pressSequentially('glass cat');
  // The cursor stays where it was, for the rest of the word.
  await search.press('ArrowLeft');
  release();
  await expect(page).toHaveURL('/?q=glass+cat');
  await search.pressSequentially('x');
  await expect(search).toHaveValue('glass caxt');
  await search.press('Backspace');
  await expect(page).toHaveURL('/?q=glass+cat');
  await expect(search).toHaveValue('glass cat');
  await expect(page.getByRole('article')).toHaveCount(7);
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

for (const turns of [0, 3]) test(`Back pressed as a reloaded page starts closes the concert (#302), ${turns} turns later`, async ({ page, isMobile, allowErrors }) => {
  allowErrors(/React error #418/); // Gone back before React has compared the page with the server's: it draws it anew.
  await page.goto('/');
  await opener(row(page, 'Saint Voltage', 'Berlin')).click();
  await expect(panel(page)).toBeVisible();
  // Next.js sets window.next as it starts, and listens to Back a little later. Next.js 15 lost what came in between.
  await page.addInitScript((turns) => {
    let next: unknown;
    const press = (left: number) => {
      if (left) return void setTimeout(press, 0, left - 1);
      performance.mark('back');
      history.back();
    };
    Object.defineProperty(window, 'next', {
      configurable: true,
      get: () => next,
      set: (value) => {
        if (!next) press(turns);
        next = value;
      },
    });
  }, turns);
  await page.reload({ waitUntil: 'commit' });
  await page.waitForFunction(() => performance.getEntriesByName('back').length === 1);
  // Once the page works, a lost Back shows. Not sooner: a click just before React draws the page anew would be lost.
  await page.waitForFunction(() => !('earlyInput' in window));
  await menu(page, isMobile).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await expect(page).toHaveURL('/');
});

test.describe('signed out', () => {
  test.use({ signedIn: false });

  for (const [when, scripts] of [['before the page works', undefined], ['while React waits for the page', PAGE_ONLY]] as const) test(`a sign-in sent ${when} waits for it`, async ({ page, user }) => {
    const release = await openWithoutScripts(page, '/login', scripts);
    if (scripts) await reactRuns(page);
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
