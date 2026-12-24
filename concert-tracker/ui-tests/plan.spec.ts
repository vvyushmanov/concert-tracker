/** From a concert to one's own calendar, the way there and a bed (#232): in its panel and on its page. */
import { readFile } from 'fs/promises';
import type { Locator, Page } from '@playwright/test';
import { concertId, endSession, expect, lightInTheDark, noSeriousProblems, panel, prisma, sideways, test } from './fixtures';

const plan = (page: Page) => page.getByRole('group', { name: 'Plan it' });
const calendar = (page: Page) => plan(page).getByRole('button', { name: /^Calendar/ });
const route = (page: Page) => plan(page).getByRole('link', { name: 'Route to the venue in Google Maps' });
const hotels = (page: Page) => plan(page).getByRole('button', { name: /^Hotels / });
const site = (page: Page, name: string) => plan(page).getByRole('link', { name: new RegExp(`^${name}`) });
const places = (id: number) => [`/?concert=${id}`, `/concerts/${id}`];
const isoDay = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
const day = (seconds: number) => isoDay(seconds).replaceAll('-', '');
const DAY = 86400;

/** What a new tab was opened with. */
async function opened(page: Page, press: () => Promise<void>, where = /google\.com/): Promise<URL> {
  const popup = page.waitForEvent('popup');
  await press();
  const tab = await popup;
  await tab.waitForURL(where);
  const url = new URL(tab.url());
  await tab.close();
  return url;
}

test('a concert goes into Google Calendar with everything filled in', async ({ page, baseURL }) => {
  const id = await concertId('Pale Harbour', 'München');
  const { dateStart, venue } = await prisma.concert.findUniqueOrThrow({ where: { id } });
  for (const from of places(id)) {
    await page.goto(from);
    await calendar(page).click();
    const url = await opened(page, () => page.getByRole('link', { name: /^Google Calendar/ }).click());
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(url.searchParams.get('text')).toBe('Pale Harbour, München');
    expect(url.searchParams.get('dates')).toBe(`${day(dateStart)}/${day(dateStart + 86400)}`);
    expect(url.searchParams.get('location')).toContain(`${venue}, `);
    expect(url.searchParams.get('details')).toContain(`${new URL(baseURL!).origin}/concerts/${id}`);
    await expect(page.getByRole('link', { name: /^Google Calendar/ })).toHaveCount(0); // the menu has closed
  }
});

test('a festival is a calendar file for all of its days', async ({ page }) => {
  const { id, dateStart } = await prisma.concert.findFirstOrThrow({ where: { eventName: 'Rust Valley Open Air 2027' } });
  for (const from of places(id)) {
    await page.goto(from);
    await calendar(page).click();
    const link = page.getByRole('link', { name: /^Apple, Outlook, others/ });
    const answer = await page.request.get((await link.getAttribute('href'))!);
    expect(answer.headers()['content-type']).toBe('text/calendar; charset=utf-8');
    const download = page.waitForEvent('download');
    await link.click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`concert-${id}.ics`);
    const text = await readFile(await file.path(), 'utf8');
    expect(text).toContain('SUMMARY:Rust Valley Open Air 2027\\, Praha\r\n');
    expect(text).toContain(`DTSTART;VALUE=DATE:${day(dateStart)}\r\nDTEND;VALUE=DATE:${day(dateStart + 3 * 86400)}\r\n`);
  }
});

test('with the session over the calendar file leads to the sign-in, and from there to the file (#296)', async ({ page, user }) => {
  const id = await concertId('Pale Harbour', 'München');
  await page.goto(`/concerts/${id}`);
  await calendar(page).click();
  await endSession(page);
  await page.getByRole('link', { name: /^Apple, Outlook, others/ }).click();
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password').fill(user.password);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Sign in' }).click();
  expect((await download).suggestedFilename()).toBe(`concert-${id}.ics`);
});

test('the way to the venue and hotels near it are in Google Maps', async ({ page }) => {
  const id = await concertId('Black Orchard', 'Praha');
  const { venue } = await prisma.concert.findUniqueOrThrow({ where: { id } });
  for (const from of places(id)) {
    await page.goto(from);
    const way = await opened(page, () => route(page).click());
    expect(way.pathname).toBe('/maps/dir/');
    expect(way.searchParams.get('destination')).toMatch(new RegExp(`^${venue}, .*Praha`));
    expect(way.searchParams.has('origin'), 'where the user starts is not sent').toBe(false);
    await hotels(page).click();
    const beds = await opened(page, () => site(page, 'Google Maps').click());
    expect(beds.pathname).toBe('/maps/search/');
    expect(beds.searchParams.get('query')).toMatch(new RegExp(`^hotels near ${venue}, .*Praha`));
  }
});

test('Booking.com and Airbnb open with the place and the nights (#244)', async ({ page }) => {
  // A flight for its days, one that lands on the next morning, one for other days only, a festival.
  const flown = await prisma.concert.findUniqueOrThrow({ where: { id: await concertId('Ashen Meridian', 'Berlin') } });
  const overnight = await prisma.concert.findUniqueOrThrow({ where: { id: await concertId('Glass Cathedral', 'İstanbul') } });
  const notFlown = await prisma.concert.findUniqueOrThrow({ where: { id: await concertId('Ashen Meridian', 'Köln') } });
  const festival = await prisma.concert.findFirstOrThrow({ where: { eventName: 'Rust Valley Open Air 2027' } });
  for (const { concert, city, from, to } of [
    { concert: flown, city: 'Berlin, Germany', from: flown.dateStart - DAY, to: flown.dateStart + 2 * DAY },
    { concert: overnight, city: 'İstanbul, ', from: overnight.dateStart, to: overnight.dateStart + DAY },
    { concert: notFlown, city: 'Köln, Germany', from: notFlown.dateStart, to: notFlown.dateStart + DAY },
    { concert: festival, city: 'Praha, ', from: festival.dateStart, to: festival.dateStart + 3 * DAY },
  ]) {
    for (const at of places(concert.id)) {
      await page.goto(at);
      await hotels(page).click();
      await expect(site(page, 'Booking.com')).toContainText(new RegExp(`, ${new Date(from * 1000).getUTCDate()} .*– ${new Date(to * 1000).getUTCDate()} `));
      const booking = await opened(page, () => site(page, 'Booking.com').click(), /booking\.com/);
      expect(booking.origin + booking.pathname).toBe('https://www.booking.com/searchresults.html');
      expect(booking.searchParams.get('ss')).toContain(city);
      await expect(site(page, 'Booking.com')).toHaveCount(0); // the menu has closed
      await hotels(page).click();
      const airbnb = await opened(page, () => site(page, 'Airbnb').click(), /airbnb\.com/);
      expect(airbnb.origin + airbnb.pathname).toBe('https://www.airbnb.com/s/homes');
      expect(airbnb.searchParams.get('query')).toContain(`${concert.venue}, `);
      for (const { searchParams } of [booking, airbnb]) {
        expect([searchParams.get('checkin'), searchParams.get('checkout')], `${concert.eventName}, ${city}`).toEqual([isoDay(from), isoDay(to)]);
      }
    }
  }
});

test('nobody knows the venue: no way there, and hotels in the city', async ({ page }) => {
  const id = await concertId('Black Orchard', 'Praha');
  await page.route(`**/api/concerts/${id}`, async (r) => r.fulfill({ json: { ...(await (await r.fetch()).json()), venue: 'TBD', postalCode: null } }));
  for (const from of places(id)) {
    await page.goto(from);
    await hotels(page).click();
    await expect(site(page, 'Google Maps')).toContainText('In Praha');
    expect(new URL((await site(page, 'Google Maps').getAttribute('href'))!).searchParams.get('query')).toMatch(/^hotels in Praha, /);
    await expect(site(page, 'Airbnb')).toContainText('In Praha, ');
    expect(new URL((await site(page, 'Airbnb').getAttribute('href'))!).searchParams.get('query')).toMatch(/^Praha, /);
    await expect(route(page)).toHaveCount(0);
  }
});

test('a concert that is over has none of them', async ({ page }) => {
  const id = await concertId('Northlane Ghosts', 'Berlin');
  for (const from of places(id)) {
    await page.goto(from);
    await expect(page.getByRole('link', { name: /^Event (page|details)/i })).toBeVisible();
    await expect(plan(page)).toHaveCount(0);
  }
});

test('Escape closes the menu first, then the panel', async ({ page }) => {
  await page.goto(`/?concert=${await concertId('Black Orchard', 'Praha')}`);
  await calendar(page).click();
  const google = page.getByRole('link', { name: /^Google Calendar/ });
  await google.focus();
  await page.keyboard.press('Escape');
  await expect(google).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expect(calendar(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
});

test('the buttons fit on a small phone', async ({ page }) => {
  const id = await concertId('Black Orchard', 'Praha');
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    for (const from of places(id)) {
      await page.goto(from);
      await expect(route(page)).toBeVisible();
      const buttons = await plan(page).locator('button, a').evaluateAll((all) =>
        all.map((b) => {
          const inside = document.createRange();
          inside.selectNodeContents(b);
          const [box, content] = [b.getBoundingClientRect(), inside.getBoundingClientRect()];
          return { top: box.top, room: Math.min(content.left - box.left, box.right - content.right) };
        })
      );
      expect(Math.min(...buttons.map((b) => b.room)), `room at the sides, ${width} px`).toBeGreaterThanOrEqual(6);
      if (width >= 360) expect(new Set(buttons.map((b) => Math.round(b.top))).size, `one row, ${width} px`).toBe(1);
      expect(await sideways(page)).toBe(0);
      for (const [button, last] of [[calendar(page), page.getByRole('link', { name: /^Apple/ })], [hotels(page), site(page, 'Airbnb')]]) {
        await button.click();
        await expect(last).toBeInViewport({ ratio: 1 });
        expect(await last.evaluate((link) => {
          const box = link.getBoundingClientRect();
          return link.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 2));
        }), `nothing covers the menu, ${width} px`).toBe(true);
        expect(await sideways(page), `with a menu, ${width} px`).toBe(0);
        await page.keyboard.press('Escape'); // the calendar's menu may cover the other button
      }
    }
  }
});

test.describe('easy to hit and to read', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(colorScheme, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      for (const from of places(await concertId('Black Orchard', 'Praha'))) {
        await page.goto(from);
        await calendar(page).click();
        const check = async (targets: Locator[]) => {
          for (const target of targets) {
            await expect(target).toBeInViewport({ ratio: 1 });
            expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(40);
          }
          await noSeriousProblems(page);
          expect(await sideways(page)).toBe(0);
          if (colorScheme === 'dark') expect(await lightInTheDark(page)).toEqual([]);
        };
        await check([calendar(page), route(page), hotels(page), page.getByRole('link', { name: /^Google Calendar/ }), page.getByRole('link', { name: /^Apple/ })]);
        await hotels(page).click();
        await expect(page.getByRole('link', { name: /^Google Calendar/ })).toHaveCount(0); // one menu at a time
        await check([site(page, 'Google Maps'), site(page, 'Booking.com'), site(page, 'Airbnb')]);
      }
    });
  }
});
