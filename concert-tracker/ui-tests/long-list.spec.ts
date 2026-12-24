/** A list longer than the page starts with (#12): 150 concerts, two dates of each of 75 bands. */
import type { Page } from '@playwright/test';
import { expect, noSeriousProblems, opener, panel, prisma, row, test, tour } from './fixtures';

test.beforeEach(async ({ user }) => {
  const now = Math.floor(Date.now() / 1000);
  const bands = await prisma.artist.findMany({ where: { name: { startsWith: 'Long Road ' } } });
  await prisma.userConcert.deleteMany({ where: { userId: user.id } });
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  await prisma.userArtist.createMany({ data: bands.map((a, i) => ({ userId: user.id, artistId: a.id, playcount: i, createdAt: now, updatedAt: now })) });
});

const rows = (page: Page) => page.getByRole('article');
const months = (page: Page) => page.getByRole('heading', { level: 3 }).filter({ hasText: /\d+ concerts?$/ }).allInnerTexts();
/** Scrolls down, a screen at a time, until `there`. */
async function scrollUntil(page: Page, there: () => Promise<boolean>) {
  await expect(async () => {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight));
    expect(await there()).toBe(true);
  }).toPass({ intervals: [50] });
}
const scrollTo = (page: Page, y: number) => scrollUntil(page, () => page.evaluate((y) => scrollY >= y, y));
/** Where the list is: what is in the middle of the screen, and how far the page is scrolled. */
const place = (page: Page) =>
  page.evaluate(() => ({
    row: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('article')?.querySelector<HTMLElement>('[data-concert-open]')?.dataset.concertOpen,
    y: Math.round(scrollY),
  }));

test('starts with 50 concerts and has them all on the way down', async ({ page }) => {
  await page.goto('/?past=1');
  await expect(rows(page)).toHaveCount(50);
  const first = await months(page);
  await expect(page.getByRole('heading', { name: 'Past concerts' }), 'after all the upcoming ones').toHaveCount(0);

  await scrollUntil(page, async () => (await rows(page).count()) === 150);
  const all = await months(page);
  expect(all.slice(0, first.length), 'a month counted all its concerts from the start').toEqual(first);
  expect(all.reduce((sum, month) => sum + Number(month.match(/(\d+) concerts?$/)![1]), 0)).toBe(150);
  await expect(page.getByRole('heading', { name: 'Past concerts' })).toBeVisible();
});

test('all of it can be read, also what was added on the way down', async ({ page, user }) => {
  // axe looks at every row, and three times as many are no other rows: 30 bands
  await prisma.userArtist.deleteMany({ where: { userId: user.id, playcount: { gte: 30 } } });
  await page.goto('/?past=1');
  await expect(rows(page)).toHaveCount(50);
  await scrollUntil(page, async () => (await rows(page).count()) >= 60);
  await expect(page.getByRole('heading', { name: 'Past concerts' })).toBeVisible();
  await noSeriousProblems(page);
});

test('the search and the tours know the concerts that are not on the page yet', async ({ page }) => {
  await page.goto('/');
  await expect(row(page, 'Long Road 75', '')).toHaveCount(0);
  await page.getByLabel('Search').fill('long road 75');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByText('2 of 150 concerts')).toBeVisible();

  await page.goto('/?sort=recent');
  await expect(rows(page)).toHaveCount(50);

  await page.goto('/?view=tours');
  await expect(rows(page)).toHaveCount(50);
  await expect(page.getByText(/^75 tours and events/)).toBeVisible();
  await scrollUntil(page, async () => (await rows(page).count()) === 75);
  await expect(tour(page, 'Long Road 75')).toHaveCount(1);
});

test('comes back to the same place', async ({ page }) => {
  await page.goto('/');
  await scrollTo(page, 8000);
  const there = await place(page);
  expect(there.row).toBeTruthy();
  const isThere = (how: string) => expect.poll(() => place(page), how).toEqual(there);

  await page.reload();
  await isThere('a reload');

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Calendar' }).click();
  await expect(page).toHaveURL('/calendar');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goBack();
  await isThere('Back from another page');

  // A page of its own, without the app.
  await page.goto('/api/auth/session');
  await page.goBack();
  await isThere('Back from another site');
});

test('comes back to the same place from a concert that was reloaded', async ({ page }) => {
  await page.goto('/');
  await scrollTo(page, 8000);
  const there = await place(page);
  expect(there.row).toBeTruthy();
  await opener(page.locator('article').filter({ has: page.locator(`[data-concert-open="${there.row}"]`) })).click();
  await expect(panel(page)).toBeVisible();
  await page.reload();
  await expect(panel(page)).toBeVisible();
  await page.goBack();
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => place(page)).toEqual(there);
});

for (const beside of [false, true]) test(`so it does when Back is pressed before the reloaded page works (#302)${beside ? ', and the list was scrolled on beside the concert' : ''}`, async ({ page, isMobile, allowErrors }) => {
  test.skip(beside && isMobile, 'on a phone the concert covers the list');
  allowErrors(/React error #418/); // Gone back before React has compared the page with the server's: it draws it anew.
  await page.goto('/');
  await scrollTo(page, beside ? 2000 : 8000);
  const there = await place(page);
  await opener(page.locator('article').filter({ has: page.locator(`[data-concert-open="${there.row}"]`) })).click();
  await expect(panel(page)).toBeVisible();
  if (beside) await scrollTo(page, 8000);
  // The server's page is there to look at, its scripts still on their way.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/_next/static/chunks/**/*.js', async (route) => {
    await held;
    await route.continue();
  });
  await page.reload({ waitUntil: 'commit' });
  await expect(rows(page)).toHaveCount(50);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL('/');
  release();
  // The server's page has the panel: without it, the page works, and the list has taken its place.
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => place(page)).toEqual(there);
});

test('stays in place when the filters change far down', async ({ page }) => {
  await page.goto('/');
  await scrollTo(page, 8000);
  const before = await rows(page).count();
  expect(before).toBeGreaterThan(50);
  // Every band matches.
  await page.getByLabel('Search').fill('long');
  await expect(page).toHaveURL('/?q=long');
  await expect(rows(page)).toHaveCount(before);
  expect(await page.evaluate(() => scrollY)).toBeGreaterThanOrEqual(8000);
});

test('a place left behind before is not the one to come back to', async ({ page }) => {
  await page.goto('/');
  await scrollTo(page, 8000);
  // Another app and back again.
  for (const state of ['hidden', 'visible']) {
    await page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  }
  // The page's own link leads to its top, and the list is as long as it was.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Concerts' }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await scrollTo(page, 6000);
  const there = await place(page);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Calendar' }).click();
  await expect(page).toHaveURL('/calendar');
  await page.goBack();
  await expect.poll(() => place(page)).toEqual(there);
});

test('the link to the page leads to its top with a concert open too, and Back to the place', async ({ page, isMobile }) => {
  test.skip(isMobile, 'an open concert is over the bars there');
  await page.goto('/');
  await scrollTo(page, 6000);
  await rows(page).nth(30).locator('[data-concert-open]').click();
  await expect(panel(page)).toBeVisible();
  const there = await place(page);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Concerts' }).click();
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await page.goBack();
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => place(page)).toEqual(there);
});

test('works in a browser that keeps nothing', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'sessionStorage', {
      get: () => {
        throw new DOMException('Access is denied for this document.', 'SecurityError');
      },
    })
  );
  await page.goto('/');
  await scrollUntil(page, async () => (await rows(page).count()) === 150);
});

test('grows when a busy phone reports the end of the list late', async ({ page }) => {
  // It hands over "far away" together with the "near" that came after it.
  await page.addInitScript(() => {
    const Real = window.IntersectionObserver;
    window.IntersectionObserver = class extends Real {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        const far = (e: IntersectionObserverEntry) => ({ target: e.target, isIntersecting: false }) as unknown as IntersectionObserverEntry;
        super((entries, observer) => callback([far(entries[0]), ...entries], observer), options);
      }
    };
  });
  await page.goto('/');
  await scrollUntil(page, async () => (await rows(page).count()) === 150);
});

test('text typed before a reloaded list works is searched for (#199)', async ({ page }) => {
  await page.goto('/');
  await scrollUntil(page, async () => (await rows(page).count()) > 50);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/_next/static/chunks/**/*.js', async (route) => {
    await held;
    await route.continue();
  });
  // It is drawn a second time at once, as long as it was.
  await page.reload({ waitUntil: 'commit' });
  const search = page.getByRole('combobox', { name: 'Search' });
  await search.pressSequentially('long road 75');
  release();
  await expect(page).toHaveURL('/?q=long+road+75');
  await expect(search).toHaveValue('long road 75');
  await expect(rows(page)).toHaveCount(2);
});
