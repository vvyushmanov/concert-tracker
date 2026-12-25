/** The page of one concert, and the ways to it. */
import type { Page } from '@playwright/test';
import { concertId, expect, noSeriousProblems, panel, prisma, sideways, test } from './fixtures';

/** A phone and a tablet, a small and a usual computer. */
const SCREENS = {
  phone: [{ width: 390, height: 844 }, { width: 820, height: 1180 }],
  desktop: [{ width: 1024, height: 768 }, { width: 1440, height: 900 }],
};

/** What a box of the page holds but doesn't show: cut off, or only there after a scroll inside it. */
const hiddenInside = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('main *')]
      .filter((el) => !el.closest('.sr-only') && getComputedStyle(el).overflow !== 'visible')
      .filter((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.tagName}.${el.className}`)
  );

test('a concert page shows all of the concert, on every screen', async ({ page, isMobile }) => {
  const id = await concertId('Ashen Meridian', 'Wien');
  // More than a screen of text, and a word longer than a line on a phone.
  const notes = `${'Doors at seven, meet at the box office.\n'.repeat(12)}https://example.com/${'a-very-long-address-'.repeat(5)}`;
  expect((await page.request.patch(`/api/concerts/${id}`, { data: { notes } })).ok()).toBe(true);
  for (const screen of SCREENS[isMobile ? 'phone' : 'desktop']) {
    await page.setViewportSize(screen);
    await page.goto(`/concerts/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: /^Ashen Meridian/ })).toBeInViewport({ ratio: 1 });
    for (const text of ['Date', 'Performers', 'Location', 'Tickets & Info', 'Personal Notes']) await expect(page.getByText(text, { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Songs for the way there' })).toBeVisible(); // comes after the rest, and moves the notes down
    expect(await hiddenInside(page)).toEqual([]);
    expect(await sideways(page), 'px to scroll sideways').toBe(0);
    // The end of it, by scrolling the page: clear of the bar at the bottom.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = page.getByRole('button', { name: 'Edit Notes' });
    await expect(last).toBeInViewport({ ratio: 1 });
    await last.click({ trial: true });

    // The whole poster: beside the text in its own proportions, above it on a narrow screen.
    const poster = (await page.getByRole('img', { name: /^Ashen Meridian/ }).boundingBox())!;
    const title = (await page.getByRole('heading', { level: 1 }).boundingBox())!;
    if (isMobile) {
      expect(poster.height).toBeGreaterThan(200);
      expect(title.y).toBeGreaterThan(poster.y + poster.height);
    } else {
      expect(poster.width / poster.height).toBeCloseTo(4 / 5, 1);
      expect(poster.width).toBeGreaterThan(200);
      expect(title.x).toBeGreaterThan(poster.x + poster.width);
    }
    // The margins and the padding take little of a small screen.
    if (screen.width < 1100) {
      expect(poster.x).toBeLessThan(80);
      const { x, width } = (await page.getByRole('button', { name: 'Hide from friends' }).boundingBox())!;
      if (!isMobile) expect(screen.width - x - width).toBeLessThan(80);
    }
    await noSeriousProblems(page);
  }
});

test('"Your Artists" is there with an artist you follow under it, or not at all', async ({ page, user }) => {
  const id = await concertId('Pale Harbour', 'München');
  const heading = page.getByText('Your Artists', { exact: true });
  await page.goto(`/concerts/${id}`);
  await expect(heading).toBeVisible();
  await expect(page.getByRole('link', { name: 'Pale Harbour', exact: true })).toBeVisible();

  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  await page.reload();
  await expect(page.getByText('Performers', { exact: true })).toBeVisible();
  await expect(heading).toBeHidden();
});

test('the links to a concert open its page, and it leads back to the concerts', async ({ page }) => {
  const artist = await prisma.artist.findUniqueOrThrow({ where: { name: 'Pale Harbour' } });
  const id = await concertId('Pale Harbour', 'München');
  for (const from of ['/calendar', `/artists/${artist.id}`, '/countries/Germany']) {
    await page.goto(from);
    await page.getByRole('link', { name: /Pale Harbour - Unplugged Evening/ }).click();
    await expect(page).toHaveURL(`/concerts/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Pale Harbour - Unplugged Evening' })).toBeInViewport();
  }
  await page.getByRole('link', { name: 'Back to concerts' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Concerts' })).toBeVisible();
});

test('an artist in the line-up leads to their concerts, whomever the user follows', async ({ page, user }) => {
  const act = await prisma.artist.findFirstOrThrow({ where: { name: 'Copper Teeth' } });
  const id = await concertId('Ashen Meridian', 'Wien');
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  await prisma.userConcert.deleteMany({ where: { userId: user.id } });
  const countries = (await prisma.userActiveCountry.findMany({ where: { userId: user.id } })).map((c) => c.countryId);
  const theirs = await prisma.concert.count({
    where: { artists: { some: { artistId: act.id } }, countryId: { in: countries }, dateStart: { gt: Date.now() / 1000 + 86400 } },
  });
  expect(theirs).toBeGreaterThan(0);

  await page.goto(`/concerts/${id}`);
  await page.getByRole('link', { name: act.name }).first().click();
  await expect(page).toHaveURL(`/artists/${act.id}`);
  await expect(page.getByRole('heading', { level: 1, name: act.name })).toBeVisible();
  await expect(page.getByText(`${theirs} upcoming concert${theirs === 1 ? '' : 's'}`, { exact: true })).toBeVisible();
  await expect(page.locator(`a[href="/concerts/${id}"]`)).toBeVisible();
});

test('a concert links to the page of each source', async ({ page }) => {
  const id = await concertId('The Quiet Machinery', 'Amsterdam');
  const { eventUrl } = await prisma.concert.findUniqueOrThrow({ where: { id } });
  for (const [from, scope] of [[`/?concert=${id}`, panel(page)], [`/concerts/${id}`, page.getByRole('main')]] as const) {
    await page.goto(from);
    const pages = scope.getByRole('link', { name: /^Event page/ });
    await expect(pages).toHaveText([/example\.com$/, /quiet-machinery\.example$/]);
    await expect(pages.first()).toHaveAttribute('href', eventUrl);
    await expect(pages.last()).toHaveAttribute('href', 'https://www.quiet-machinery.example/tour');
    expect(await sideways(page), 'px to scroll sideways').toBe(0);
  }
});

test('a concert says which site has dropped it, and is only called gone when all have', async ({ page }) => {
  const [half, whole] = [await concertId('Ruin & Reverie', 'Warszawa'), await concertId('Glass Cathedral', 'Sofia')];
  for (const [address, scope] of [[(id: number) => `/?concert=${id}`, panel(page)], [(id: number) => `/concerts/${id}`, page.getByRole('main')]] as const) {
    await page.goto(address(half));
    await expect(scope.getByRole('note')).toHaveText('ruin-reverie.example no longer lists this concert, example.com still does.');
    await expect(scope.getByRole('link', { name: /^Event page/ })).toHaveText([/example\.com$/]);
    await page.goto(address(whole));
    await expect(scope.getByRole('note')).toContainText(/^No longer listedAs of .*, example\.com and glass-cathedral\.example no longer list this concert\. It may be cancelled or moved/);
    expect(await sideways(page), 'px to scroll sideways').toBe(0);
  }
});

test('a past concert that its site had dropped says so', async ({ page }) => {
  const id = await concertId('Northlane Ghosts', 'Praha');
  for (const [address, scope] of [[`/?concert=${id}`, panel(page)], [`/concerts/${id}`, page.getByRole('main')]] as const) {
    await page.goto(address);
    await expect(scope.getByRole('note')).toHaveText(/^No longer listedexample\.com stopped listing this concert before its date \(noticed .*\)\. It may not have taken place\.$/);
  }
});

test('a concert that could not be loaded is not called gone', async ({ page, allowErrors }) => {
  allowErrors(/50[03]|404|Failed to load/);
  const heading = page.getByRole('heading', { level: 1 });
  await page.goto('/concerts/999999999');
  await expect(heading).toHaveText('Concert Not Found');

  const id = await concertId('Ashen Meridian', 'Wien');
  await page.route(`**/api/concerts/${id}`, (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto(`/concerts/${id}`);
  await expect(heading).toHaveText("Couldn't load this concert");
  await expect(page.getByRole('main')).not.toContainText(/not found/i);
  await page.unroute(`**/api/concerts/${id}`);
  await page.reload();
  await expect(heading).toHaveText(/^Ashen Meridian/);
});

test('"Hide from friends" that was not saved says so', async ({ page, allowErrors }) => {
  allowErrors(/503|Failed to (save|update)/);
  const id = await concertId('Ashen Meridian', 'Wien');
  await page.goto(`/concerts/${id}`);
  const hide = page.getByRole('button', { name: 'Hide from friends' });
  await expect(hide).toHaveAttribute('aria-pressed', 'false');
  await page.route(`**/api/concerts/${id}`, (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
  await hide.click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText("Couldn't save. Try again.");
  await expect(hide).toHaveAttribute('aria-pressed', 'false');
  await page.unroute(`**/api/concerts/${id}`);
  await hide.click();
  await expect(hide).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
});
