/** The page of one concert, and the ways to it. */
import type { Page } from '@playwright/test';
import { concertId, expect, noSeriousProblems, prisma, sideways, test } from './fixtures';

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
    expect(await hiddenInside(page)).toEqual([]);
    expect(await sideways(page), 'px to scroll sideways').toBe(0);
    // The end of it, by scrolling the page: clear of the bar at the bottom.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.getByRole('button', { name: 'Edit Notes' })).toBeInViewport({ ratio: 1 });
    await noSeriousProblems(page);
  }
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
