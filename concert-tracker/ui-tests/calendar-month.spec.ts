/** The calendar's open month is in the URL (#155): it is there again after a concert, a reload, or in a shared link. */
import type { Page } from '@playwright/test';
import { concertId, expect, prisma, test } from './fixtures';

const DAY = 86400;
/** The browser is two days ahead: the oldest concert, 30 days ago, is never in this month. */
const NOW = new Date((Math.floor(Date.now() / 1000 / DAY) * DAY + 2 * DAY + DAY / 2) * 1000);

/** The month `by` months from this one: its first day, and as the URL has it. */
const month = (by: number) => new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + by));
const key = (by: number) => month(by).toISOString().slice(0, 7);

/** The month the calendar shows, by the name over its days. A phone has the short one. */
const opened = (page: Page, isMobile: boolean, by: number) =>
  expect(page.getByRole('heading', { level: 2, name: month(by).toLocaleDateString('en-US', { timeZone: 'UTC', month: isMobile ? 'short' : 'long', year: 'numeric' }), exact: true })).toBeVisible();

async function move(page: Page, by: number) {
  for (let i = 0; i < Math.abs(by); i++) await page.getByRole('button', { name: by < 0 ? 'Previous month' : 'Next month' }).click();
}
const link = (page: Page, to: string) => page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).getByRole('link', { name: to });

test.beforeEach(({ page }) => page.clock.setFixedTime(NOW));

test('going back from a concert shows the month that was open', async ({ page, isMobile }) => {
  const past = await prisma.concert.findFirstOrThrow({ orderBy: { dateStart: 'asc' } });
  const day = new Date(past.dateStart * 1000);
  const pastMonth = (day.getUTCFullYear() - NOW.getUTCFullYear()) * 12 + day.getUTCMonth() - NOW.getUTCMonth();
  expect(pastMonth).toBeLessThan(0);

  await page.goto('/');
  await link(page, 'Calendar').click();
  await opened(page, isMobile, 0);
  await expect(page).toHaveURL('/calendar');

  await move(page, 2);
  await opened(page, isMobile, 2);
  await page.getByRole('link', { name: /Pale Harbour.*München/ }).click();
  await expect(page).toHaveURL(`/concerts/${await concertId('Pale Harbour', 'München')}`);
  await page.goBack();
  await opened(page, isMobile, 2);
  await expect(page).toHaveURL(`/calendar?month=${key(2)}`);

  // A month that is over: its concerts are loaded again.
  await move(page, pastMonth - 2);
  await opened(page, isMobile, pastMonth);
  const concert = page.getByRole('link', { name: /Iron Lullaby.*Tbilisi/ });
  await concert.click();
  await expect(page).toHaveURL(`/concerts/${past.id}`);
  await page.goBack();
  await opened(page, isMobile, pastMonth);
  await expect(concert).toBeVisible();
  await page.reload();
  await opened(page, isMobile, pastMonth);
  await expect(concert).toBeVisible();

  // The months looked through are no pages of their own: Back leaves the calendar.
  await page.goBack();
  await expect(page).toHaveURL('/');
});

test('the month stays with the filters, and on the calendar', async ({ page, isMobile }) => {
  await page.goto(`/calendar?cc=tr&month=${key(1)}`);
  await opened(page, isMobile, 1);
  await expect(link(page, 'Concerts')).toHaveAttribute('href', '/?cc=tr');
  await expect(link(page, 'Map')).toHaveAttribute('href', '/map?cc=tr');

  if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByRole('button', { name: isMobile ? 'Reset' : 'Clear Filters' }).click();
  if (isMobile) await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`/calendar?month=${key(1)}`);
  await opened(page, isMobile, 1);

  // This month again, from the navigation or by its button: it needs no key.
  await link(page, 'Calendar').click();
  await opened(page, isMobile, 0);
  await expect(page).toHaveURL('/calendar');
  await move(page, -1);
  await expect(page).toHaveURL(`/calendar?month=${key(-1)}`);
  await move(page, 1);
  await opened(page, isMobile, 0);
  await expect(page).toHaveURL('/calendar');
});

test('a day that was chosen goes with its month', async ({ page, isMobile }) => {
  const { dateStart } = await prisma.concert.findUniqueOrThrow({ where: { id: await concertId('Pale Harbour', 'München') } });
  const date = new Date(dateStart * 1000);
  await page.goto(`/calendar?month=${date.toISOString().slice(0, 7)}`);
  await page.getByRole('button', { name: new RegExp(`^${date.getUTCDate()} .*Pale Harbour`) }).click();
  const chosen = page.getByRole('heading', { name: /^Concerts on / });
  await expect(chosen).toBeVisible();
  await move(page, 1);
  await expect(chosen).toHaveCount(0);
  await move(page, -1);
  await expect(page.getByRole('heading', { name: /^Upcoming Concerts/ })).toBeVisible();
  await expect(chosen).toHaveCount(0);
});

for (const [what, months] of [['no month of a year', ['', 'soon', '2026-13', '2026-00']], ['not written as one', ['2026-1', '0001-01', '99999-01', '2026-11-05']]] as const) test(`a wrong month in the URL is this month: ${what}`, async ({ page, isMobile }) => {
  for (const wrong of months) {
    await page.goto(`/calendar?month=${wrong}`);
    await opened(page, isMobile, 0);
  }
  await move(page, 1);
  await opened(page, isMobile, 1);
  await expect(page).toHaveURL(`/calendar?month=${key(1)}`);
});

test('a month long before any concert is empty, not an error', async ({ page }) => {
  await page.goto('/calendar?month=1970-01');
  await expect(page.getByRole('heading', { name: 'Concerts in January 1970 (0)' })).toBeVisible();
});
