/** Where the facts of a concert lead (#191): the artist, the day, the venue, the city, the country. */
import type { Page } from '@playwright/test';
import { concertId, expect, noSeriousProblems, panel, prisma, row, sideways, test } from './fixtures';

const artistId = async (name: string) => (await prisma.artist.findUniqueOrThrow({ where: { name } })).id;
const link = (page: Page, name: string | RegExp) => panel(page).getByRole('link', { name, exact: true });

test("the panel's title leads to the artist, and Back returns to the panel", async ({ page }) => {
  await page.goto(`/?concert=${await concertId('Black Orchard', 'Praha')}`);
  const title = panel(page).getByRole('heading', { level: 2 });
  await expect(title).toHaveText('Pale Harbour · Iron Lullaby'); // the two of them the user follows
  await title.getByRole('link', { name: 'Iron Lullaby' }).click();
  await expect(page).toHaveURL(`/artists/${await artistId('Iron Lullaby')}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Iron Lullaby' })).toBeVisible();
  await page.goBack();
  await expect(title).toBeVisible();
});

test('the day opens its month in the calendar', async ({ page }) => {
  const id = await concertId('The Quiet Machinery', 'Paris'); // in four months
  const { dateStart } = await prisma.concert.findUniqueOrThrow({ where: { id } });
  const day = new Date(dateStart * 1000);
  // "Apr 2027" on a phone
  const month = new RegExp(`^${day.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}[a-z]* ${day.getUTCFullYear()}$`);
  for (const [from, scope] of [[`/?concert=${id}`, panel(page)], [`/concerts/${id}`, page.locator('body')]] as const) {
    await page.goto(from);
    await scope.getByRole('link', { name: new RegExp(`${day.getUTCFullYear()}$`) }).click();
    await expect(page).toHaveURL(`/calendar?month=${day.toISOString().slice(0, 7)}`);
    await expect(page.getByRole('heading', { name: month })).toBeVisible();
  }
});

test('the venue opens in Google Maps', async ({ page }) => {
  const id = await concertId('Pale Harbour', 'München');
  for (const [from, scope] of [[`/?concert=${id}`, panel(page)], [`/concerts/${id}`, page.locator('body')]] as const) {
    await page.goto(from);
    const popup = page.waitForEvent('popup');
    await scope.getByRole('link', { name: /^Backstein Halle/ }).click();
    await (await popup).waitForURL('https://www.google.com/maps/search/**');
    expect(new URL((await popup).url()).searchParams.get('query')).toMatch(/^Backstein Halle, .*München, Germany$/);
  }
});

test('a venue nobody knows yet is no link', async ({ page }) => {
  const id = await concertId('Pale Harbour', 'München');
  await page.route(`**/api/concerts/${id}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), venue: 'TBD' } });
  });
  await page.goto(`/?concert=${id}`);
  await expect(panel(page).getByText('TBD')).toBeVisible();
  await expect(link(page, /TBD/)).toHaveCount(0);
  await expect(link(page, 'München')).toBeVisible();
});

test('the city and the country show the concerts there, and Back returns to the concert', async ({ page }) => {
  const id = await concertId('The Quiet Machinery', 'Berlin'); // far down the list
  await page.goto('/?when=180&sort=recent');
  const opener = row(page, 'The Quiet Machinery', 'Berlin').locator('[data-concert-open]');
  await opener.click();
  await expect(page).toHaveURL(`/?when=180&sort=recent&concert=${id}`);
  // The list is on the page already: nothing is loaded again. What Next.js gets ahead for a link, without its data, is no load.
  const loads: string[] = [];
  page.on('request', (r) => new URL(r.url()).searchParams.has('_rsc') && !r.headers()['next-router-prefetch'] && loads.push(r.url()));

  await link(page, 'Berlin').click();
  await expect(page).toHaveURL('/?city=Berlin&cc=de');
  await expect(panel(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Remove filter city Berlin' })).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const rows = page.getByRole('article');
  await expect(rows.first()).toBeInViewport();
  expect(await rows.count()).toBeGreaterThan(1);
  for (const text of await rows.allInnerTexts()) expect(text).toContain('Berlin');

  await page.goBack();
  await expect(page).toHaveURL(`/?when=180&sort=recent&concert=${id}`);
  await link(page, 'Germany').click();
  await expect(page).toHaveURL('/?cc=de');
  // The address changes before the list does. This button comes with the country's rows.
  await expect(page.getByRole('button', { name: 'Remove filter Germany' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove filter city Berlin' })).toBeHidden();
  for (const text of await rows.allInnerTexts()) expect(text).toContain('DE');
  await page.goBack();
  await expect(panel(page)).toBeVisible();
  expect(loads.filter((url) => new URL(url).pathname === '/')).toEqual([]);

  // And closing the panel is still the way back to the list it was opened from.
  await panel(page).getByRole('button', { name: 'Close details' }).click();
  await expect(page).toHaveURL('/?when=180&sort=recent');
});

test('the same from the page of a concert', async ({ page }) => {
  const id = await concertId('The Quiet Machinery', 'Berlin');
  for (const [name, url] of [['Berlin', '/?city=Berlin&cc=de'], ['Germany', '/?cc=de']]) {
    await page.goto(`/concerts/${id}`);
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(url);
    await expect(page.getByRole('article').first()).toContainText('DE');
  }
});

test('the city stays chosen on the calendar and the map until it is taken off', async ({ page, isMobile }) => {
  for (const path of ['/', '/calendar', '/map']) {
    await page.goto(`${path}?city=Berlin&cc=de`);
    if (isMobile) await page.getByRole('button', { name: /^Filters/ }).first().click();
    const chips = page.getByRole('group', { name: 'Countries' });
    const berlin = chips.getByRole('button', { name: 'Berlin' });
    await expect(berlin).toHaveAttribute('aria-pressed', 'true');
    await berlin.click();
    await expect(berlin).toHaveCount(0);
    await expect(page).toHaveURL(`${path}?cc=de`);
    await expect(chips.getByRole('button', { name: 'Germany' })).toHaveAttribute('aria-pressed', 'true');
  }
});

test("from a notification's list, a country shows the whole list's concerts there", async ({ page, user }) => {
  const told = await concertId('The Quiet Machinery', 'Berlin');
  const { id } = await prisma.notification.create({
    data: { userId: user.id, type: 'NEW_CONCERTS', message: '1 new concert.', concertIds: JSON.stringify([told]), createdAt: Math.floor(Date.now() / 1000) },
  });
  const rows = page.getByRole('article');
  const banner = page.getByText(/^1 new concert from your notification of/);
  await page.goto(`/?news=${id}`);
  await expect(banner).toBeVisible();
  await expect(rows).toHaveCount(1);
  await rows.locator('[data-concert-open]').click();
  await link(page, 'Germany').click();
  await expect(page).toHaveURL('/?cc=de');
  await expect(banner).toHaveCount(0);
  await expect(row(page, 'Pale Harbour', 'München')).toBeVisible(); // not in the message
  await page.goBack();
  await expect(page).toHaveURL(`/?news=${id}&concert=${told}`);
  await expect(panel(page)).toBeVisible();
  await expect(rows).toHaveCount(1);
});

test('the line-up leads to the artists, with a player or without', async ({ page }) => {
  // Pale Harbour has no player, Black Orchard has one.
  const id = await concertId('Black Orchard', 'Praha');
  for (const [from, scope] of [[`/?concert=${id}`, panel(page)], [`/concerts/${id}`, page.locator('body')]] as const) {
    await page.goto(from);
    const names = scope.getByRole('listitem');
    await names.getByRole('link', { name: /^Pale Harbour/ }).click();
    await expect(page).toHaveURL(`/artists/${await artistId('Pale Harbour')}`);
    await page.goto(from);
    await names.getByRole('button', { name: /^Black Orchard/ }).click();
    await names.getByRole('link', { name: "Black Orchard's concerts and more" }).click();
    await expect(page).toHaveURL(`/artists/${await artistId('Black Orchard')}`);
  }
});

for (const [artist, city] of [['Black Orchard', 'Praha'], ['Pale Harbour', 'München']]) {
  test(`the links are easy to hit and to read: ${artist}, ${city}`, async ({ page }) => {
    await page.goto(`/?concert=${await concertId(artist, city)}`);
    const facts = panel(page).locator('dl, h2').getByRole('link');
    await expect(facts.first()).toBeVisible();
    const boxes = (await Promise.all((await facts.all()).map((l) => l.boundingBox()))).map((b) => b!);
    expect(boxes.length).toBeGreaterThanOrEqual(5);
    for (const b of boxes) expect(b.height).toBeGreaterThanOrEqual(28);
    await noSeriousProblems(page);
    expect(await sideways(page)).toBe(0);
  });
}
