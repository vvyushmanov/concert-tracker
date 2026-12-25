/** The calendar and the map on every screen, and the concerts the map has no place for. */
import type { Locator, Page } from '@playwright/test';
import { concertId, expect, mark, noSeriousProblems, pressMark, prisma, test } from './fixtures';

/** Both sides of 1024 px, where the filters move into a sheet: a phone and a tablet, a small and a usual computer. */
const SCREENS = {
  phone: [{ width: 390, height: 844 }, { width: 820, height: 1180 }],
  desktop: [{ width: 1024, height: 768 }, { width: 1440, height: 900 }],
};
const screens = (isMobile: boolean) => SCREENS[isMobile ? 'phone' : 'desktop'];
const box = async (l: Locator) => (await l.boundingBox())!;
const heightOf = (page: Page, bar: string) => page.evaluate((v) => {
  const probe = document.createElement('div');
  probe.style.cssText = `position:fixed;height:var(${v})`;
  document.body.append(probe);
  const { height } = probe.getBoundingClientRect();
  probe.remove();
  return height;
}, bar);

/** The box around it that cuts it off for good: it hides what doesn't fit, and nothing inside it scrolls. */
const cutOffBy = (l: Locator) => l.evaluate((el) => {
  let inner: Element = el;
  for (let box = el.parentElement; box; box = box.parentElement) {
    const { overflowY } = getComputedStyle(box);
    if (overflowY === 'auto' || overflowY === 'scroll') inner = box;
    else if (overflowY !== 'visible' && inner.getBoundingClientRect().bottom > box.getBoundingClientRect().bottom + 1) return box.className;
  }
  return null;
});

const dayOf = async (id: number) => new Date((await prisma.concert.findUniqueOrThrow({ where: { id } })).dateStart * 1000);
const say = (d: Date, options: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-US', { timeZone: 'UTC', ...options });

/** The grid's cell of a concert's day, on whichever month it is. */
async function calendarDay(page: Page, date: Date) {
  const month = page.getByRole('heading', { level: 2, name: /^[A-Z][a-z]+ \d{4}$/ });
  // A phone shows "Dec 2026"
  const wanted = [say(date, { month: 'long', year: 'numeric' }), say(date, { month: 'short', year: 'numeric' })];
  if (!wanted.includes(await month.innerText())) await page.getByRole('button', { name: 'Next month' }).click();
  await expect.poll(async () => wanted.includes(await month.innerText())).toBe(true);
  return page.getByRole('button', { name: new RegExp(`^${date.getUTCDate()} ${say(date, { month: 'long' })}: `) });
}

test('the calendar shows the whole month, with the concerts next to it or below', async ({ page, isMobile }) => {
  for (const screen of screens(isMobile)) {
    await page.setViewportSize(screen);
    await page.goto('/calendar');
    const days = page.getByRole('button', { name: /^\d+ [A-Z][a-z]+(:|$)/ });
    const boxes = await Promise.all((await days.all()).map(box));
    expect(boxes.length % 7).toBe(0);
    for (const [i, b] of boxes.entries()) {
      expect(b.width, 'wide enough for a finger').toBeGreaterThan(40);
      expect(b.x + b.width, 'on the screen').toBeLessThanOrEqual(screen.width);
      if (i % 7) expect(b.x, 'beside the day before it').toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width);
      if (i >= 7) expect(b.y, 'under the week before it').toBeGreaterThanOrEqual(boxes[i - 7].y + boxes[i - 7].height);
    }
    const last = boxes[boxes.length - 1];
    const list = await box(page.getByRole('heading', { name: /^Upcoming Concerts/ }));
    if (isMobile) {
      expect(boxes[6].x + boxes[6].width - boxes[0].x, 'the full width').toBeGreaterThan(screen.width * 0.8);
      expect(list.y, 'the list is under the month').toBeGreaterThan(last.y + last.height);
    }
    expect(await cutOffBy(days.last())).toBeNull();
  }
});

test('a day of the calendar lists its concerts', async ({ page }) => {
  const id = await concertId('Pale Harbour', 'München');
  const date = await dayOf(id);
  await page.goto('/calendar');
  const day = await calendarDay(page, date);
  await expect(day).toHaveAccessibleName(/: 1 concert, Pale Harbour$/);
  await day.click();
  await expect(day).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: `Concerts on ${say(date, { month: 'long', day: 'numeric', year: 'numeric' })}` })).toBeInViewport();
  await page.getByRole('link', { name: /Pale Harbour/ }).click();
  await expect(page).toHaveURL(`/concerts/${id}`);
});

test('a day of the calendar shows what is saved, by its name or on a phone by its mark', async ({ page, isMobile }) => {
  await page.goto('/calendar');
  for (const [artist, city, status] of [['Pale Harbour', 'München', null], ['Glass Cathedral', 'İstanbul', 'interested']] as const) {
    const day = await calendarDay(page, await dayOf(await concertId(artist, city)));
    await expect(day).toHaveAccessibleName(new RegExp(`: 1 concert, ${artist}${status ? ` \\(${status}\\)` : ''}$`));
    // A star or a ticket for a saved concert, a dot for another; the names only where they fit.
    const icon = day.locator('svg').filter({ visible: true });
    await expect(icon).toHaveCount(status ? 1 : 0);
    await expect(day.locator('.rounded-full').filter({ visible: true })).toHaveCount(isMobile && !status ? 1 : 0);
    await expect(day.getByText(artist, { exact: true })).toBeVisible({ visible: !isMobile });
  }
});

test("the calendar's filters", async ({ page, isMobile }) => {
  await page.goto('/calendar');
  const all = page.getByRole('heading', { name: 'Upcoming Concerts (39)' });
  await expect(all).toBeVisible();
  const country = page.getByRole('group', { name: 'Countries' }).getByRole('button', { name: /^Turkey/ });
  const open = page.getByRole('button', { name: /^Filters/ });
  if (isMobile) {
    await expect(country).toBeHidden();
    await open.click();
    await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
    await noSeriousProblems(page);
  }
  await expect(country).toHaveText('Turkey3');
  await country.click();
  await expect(country).toHaveAttribute('aria-pressed', 'true');
  if (isMobile) {
    await page.getByRole('button', { name: 'Show 3 concerts' }).click();
    await expect(country).toBeHidden();
    await expect(open).toHaveText('Filters(1)');
    await expect(open).toBeFocused();
  }
  await expect(page.getByRole('heading', { name: 'Upcoming Concerts (3)' })).toBeVisible();
  if (isMobile) await open.click();
  await page.getByRole('button', { name: isMobile ? 'Reset' : 'Clear Filters' }).click();
  if (isMobile) await page.keyboard.press('Escape');
  await expect(country).toBeVisible({ visible: !isMobile });
  await expect(all).toBeVisible();
});

for (const screen of SCREENS.phone) {
  test(`the map has the space between the bars, with its filters and list over it, ${screen.width} px wide`, async ({ page, isMobile }) => {
    test.skip(!isMobile, 'on a computer they are beside the map');
    await page.setViewportSize(screen);
    await page.goto('/map');
    const map = page.locator('.leaflet-container');
    await expect(map).toBeVisible();
    const top = await heightOf(page, '--bar-top');
    const bottom = await heightOf(page, '--bar-bottom');
    expect(await box(map)).toEqual({ x: 0, y: top, width: screen.width, height: screen.height - top - bottom });

    for (const [button, name, inside] of [
      [/^Filters/, 'Filters', page.getByRole('button', { name: 'Next Month' })],
      [/^List/, 'Concerts', page.getByRole('textbox', { name: 'Search concerts' })],
    ] as const) {
      const opener = page.getByRole('button', { name: button });
      const sheet = page.getByRole('dialog', { name });
      await expect(inside).toBeHidden();
      await opener.click();
      await expect(sheet).toBeVisible();
      await expect(inside).toBeVisible();
      await noSeriousProblems(page);
      await sheet.getByRole('button', { name: `Close ${name.toLowerCase()}` }).click();
      await expect(sheet).toBeHidden();
      await expect(opener).toBeFocused();
      await opener.click();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    }
  });
}

test("the map's filters, and the way back when they leave nothing", async ({ page, isMobile }) => {
  await page.goto('/map');
  const found = page.getByText(/^\d+ concerts found/);
  await expect(found).toHaveText('39 concerts found');
  const open = page.getByRole('button', { name: /^Filters/ });
  if (isMobile) await open.click();
  // The first saved concert is in eight days.
  await page.getByRole('button', { name: 'Next Week' }).click();
  const saved = page.getByRole('button', { name: 'Saved', exact: true });
  await saved.click();
  if (isMobile) await page.getByRole('button', { name: 'Show 0 concerts' }).click();
  await expect(page.getByText('No concerts found')).toBeVisible();
  if (isMobile) {
    await expect(open).toHaveText('Filters(2)');
    await open.click();
  }
  await page.getByRole('button', { name: isMobile ? 'Reset' : 'Clear All Filters' }).click();
  await expect(found).toHaveText('39 concerts found');
  await expect(page.getByRole('button', { name: 'Saved', exact: true, pressed: true })).toHaveCount(0);
  await expect(page.getByText('No concerts found')).toBeHidden();
});

test('the map shows the period chosen last, also when the answer for the one before it comes later', async ({ page, isMobile }) => {
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  // The map opens with a year. That answer waits until the next one is on the screen.
  await page.route('**/api/map/concerts?*', async (route) => {
    const response = await route.fetch();
    await held;
    // The page may have stopped waiting for it.
    await route.fulfill({ response }).catch(() => {});
  }, { times: 1 });
  const first = page.waitForRequest('**/api/map/concerts?*');
  await page.goto('/map');
  const year = await first;
  const over = Promise.race([page.waitForEvent('requestfinished', (r) => r === year), page.waitForEvent('requestfailed', (r) => r === year)]);
  if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByRole('button', { name: 'Next Week' }).click();
  const found = page.getByText(/^\d+ concerts found/);
  await expect(found).toHaveText('2 concerts found');
  answer();
  await over;
  // Time to show it, if the page took it.
  await page.evaluate(() => new Promise((done) => setTimeout(() => requestAnimationFrame(done), 200)));
  await expect(found).toHaveText('2 concerts found');
  if (isMobile) await expect(page.getByRole('button', { name: 'Show 2 concerts' })).toBeVisible();
});

test('the months under the timeline can be read', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the timeline is only on a computer');
  for (const screen of screens(false)) {
    await page.setViewportSize(screen);
    await page.goto('/map');
    await expect(page.getByText('39 concerts found')).toBeAttached();
    const map = await box(page.locator('.leaflet-container'));
    for (const period of ['Next Year', 'Next Week']) {
      await page.getByRole('button', { name: period }).click();
      const months = page.getByText(/^[A-Z][a-z]{2} \d{4}$/);
      await expect(months.first()).toBeVisible();
      const labels = await Promise.all((await months.all()).map(box));
      expect(labels.length, `${period} at ${screen.width} px`).toBeGreaterThan(1);
      for (const [i, label] of labels.entries()) {
        expect(label.x, 'not cut off').toBeGreaterThanOrEqual(map.x);
        expect(label.x + label.width, 'not cut off').toBeLessThanOrEqual(map.x + map.width);
        if (i) expect(label.x, 'clear of the one before it').toBeGreaterThan(labels[i - 1].x + labels[i - 1].width + 4);
      }
    }
  }
});

test("a concert in a city without coordinates is in the list, not at 0°, 0°", async ({ page, isMobile }) => {
  const answer = page.waitForResponse((r) => r.url().includes('/api/map/concerts'));
  await page.goto('/map');
  const { concerts } = await (await answer).json();
  const graz = concerts.filter((c: { city: string }) => c.city === 'Graz');
  expect(graz.map((c: { coordinates: unknown }) => c.coordinates)).toEqual([null]);

  // Every other concert is on the map: alone, or in the number on a group.
  await expect
    .poll(async () => {
      const groups = await page.locator('.custom-cluster-icon').allInnerTexts();
      return groups.reduce((sum, n) => sum + parseInt(n, 10), 0) + (await page.locator('.custom-concert-marker').count());
    })
    .toBe(concerts.length - 1);

  const heading = page.getByRole('heading', { name: 'Not on the map (1)' });
  await expect(heading).not.toBeInViewport();
  await page.getByRole('button', { name: '1 concert is not on the map' }).click();
  await expect(heading).toBeInViewport();
  await expect(heading).toBeFocused();
  await expect(page.getByRole('region', { name: 'Not on the map (1)' })).toContainText('Graz, Austria');

  await page.getByRole('textbox', { name: 'Search concerts' }).fill('graz');
  await expect(page.getByText('0 concerts in this area')).toBeVisible();
  await expect(page.locator('.custom-cluster-icon, .custom-concert-marker')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Black Orchard/ })).toHaveCount(1);
});

/** Opens a marker's popup and follows its link. */
async function followPopup(page: Page, name: string, id: number) {
  const marker = page.getByRole('button', { name });
  await marker.click();
  const link = page.getByRole('link', { name: 'View details' });
  await expect(link).toBeVisible();
  // The map moves to show the popup. A marker that leaves it takes its popup with it.
  await page.waitForFunction(() => !document.querySelector('.leaflet-pan-anim'));
  await expect(marker).toBeInViewport();
  await expect(page.getByText('1 concert at selected location')).toBeAttached();
  await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(`/concerts/${id}`);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}
/** A phone held sideways, with the browser's own bars. */
const SIDEWAYS = { width: 740, height: 340 };

for (const [device, screen] of [...[...SCREENS.phone, SIDEWAYS].map((s) => ['phone', s] as const), ...SCREENS.desktop.map((s) => ['desktop', s] as const)]) {
  test(`a marker's popup leads to the concert, also on a phone held sideways: ${screen.width} by ${screen.height}`, async ({ page, isMobile }) => {
    test.skip(isMobile !== (device === 'phone'), 'a screen of the other kind');
    await page.setViewportSize(screen);
    await page.goto('/map');
    await expect(page.getByText('39 concerts found')).toBeAttached();
    // Two that stand alone, far from each other: Paris and İstanbul.
    if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click();
    await page.getByRole('button', { name: 'Next 2 Weeks' }).click();
    await page.getByRole('button', { name: 'Saved', exact: true }).click();
    if (isMobile) await page.keyboard.press('Escape');
    await expect(page.getByText(/^2 concerts found/)).toBeAttached();
    await expect(page.locator('.custom-concert-marker')).toHaveCount(2);
    await followPopup(page, 'Glass Cathedral - European Tour', await concertId('Glass Cathedral', 'İstanbul'));
  });
}

test("a mark set at a marker leaves its popup and its concerts there", async ({ page, user, isMobile }) => {
  await prisma.userConcert.updateMany({ where: { userId: user.id, concertId: await concertId('Glass Cathedral', 'İstanbul') }, data: { status: 'INTERESTED' } });
  await page.goto('/map');
  await expect(page.getByText('39 concerts found')).toBeAttached();
  if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByRole('button', { name: 'Next 2 Weeks' }).click();
  await page.getByRole('button', { name: 'Saved', exact: true }).click();
  if (isMobile) await page.keyboard.press('Escape');
  await expect(page.locator('.custom-concert-marker')).toHaveCount(2);
  const marker = page.getByRole('button', { name: 'Glass Cathedral - European Tour' });
  await marker.click();
  const popup = page.locator('.leaflet-popup');
  await expect(popup).toContainText('Interested: You');
  await page.waitForFunction(() => !document.querySelector('.leaflet-pan-anim'));

  // The map moved by hand, until the marker is at its top and most of the popup above it.
  const map = await box(page.locator('.leaflet-container'));
  const up = (await box(marker)).y - map.y - 30;
  await page.mouse.move(map.x + 20, map.y + (map.height + up) / 2);
  await page.mouse.down();
  await page.mouse.move(map.x + 20, map.y + (map.height - up) / 2, { steps: 4 });
  await page.waitForTimeout(100); // a still hand: the map doesn't slide on
  await page.mouse.up();
  const there = await box(marker);
  expect(Math.abs(there.y - map.y - 30)).toBeLessThan(5);

  if (isMobile) await page.getByRole('button', { name: /^List/ }).click();
  const here = page.getByText('1 concert at selected location');
  await expect(here).toBeVisible();
  await pressMark(page, mark(page, 'Going'));
  await expect(popup).toContainText('Going: You');
  await expect(popup).not.toContainText('Interested: You');
  await expect(here).toBeVisible();
  await expect(mark(page, 'Going')).toHaveCount(1);
  await page.waitForTimeout(400); // as long as the map takes to move
  expect(await box(marker), 'the map is where the user left it').toEqual(there);
});

test('a marker left far behind takes its popup with it, and the list goes on with what is in view (#327)', async ({ page, isMobile }) => {
  await page.goto('/map');
  await expect(page.getByText('39 concerts found')).toBeAttached();
  if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByRole('button', { name: 'Next 2 Weeks' }).click();
  await page.getByRole('button', { name: 'Saved', exact: true }).click();
  if (isMobile) await page.keyboard.press('Escape');
  await expect(page.locator('.custom-concert-marker')).toHaveCount(2);
  await page.getByRole('button', { name: 'Glass Cathedral - European Tour' }).click();
  await expect(page.locator('.leaflet-popup')).toBeVisible();
  await expect(page.getByText('1 concert at selected location')).toBeAttached();
  await page.waitForFunction(() => !document.querySelector('.leaflet-pan-anim'));

  const map = await box(page.locator('.leaflet-container'));
  for (let i = 0; i < 3; i++) {
    await page.mouse.move(map.x + 10, map.y + map.height / 2);
    await page.mouse.down();
    await page.mouse.move(map.x + map.width - 10, map.y + map.height / 2, { steps: 4 });
    await page.mouse.up();
  }
  await expect(page.locator('.leaflet-popup')).toHaveCount(0);
  await expect(page.getByText('0 concerts in this area')).toBeAttached();
});

test('a period of its own on the map, and a popup longer than the map', async ({ page, isMobile }) => {
  const festival = await prisma.concert.findFirstOrThrow({ where: { eventName: { startsWith: 'Rust Valley Open Air' } } });
  expect((await page.request.patch(`/api/concerts/${festival.id}`, { data: { status: 'GOING' } })).ok()).toBe(true);
  if (isMobile) await page.setViewportSize(SIDEWAYS);
  await page.goto('/map');
  await expect(page.getByText('39 concerts found')).toBeAttached();
  const filters = page.getByRole('button', { name: /^Filters/ });
  if (isMobile) await filters.click();
  await page.getByRole('button', { name: 'Custom Range' }).click();
  // The last concert of the year alone.
  await page.getByLabel('Start Date').fill(new Date(festival.dateStart * 1000).toISOString().slice(0, 10));
  if (isMobile) {
    await page.keyboard.press('Escape');
    await expect(filters).toHaveText('Filters(1)');
  }
  await expect(page.getByText('1 concerts found')).toBeAttached();
  await expect(page.locator('.custom-concert-marker')).toHaveCount(1);
  await followPopup(page, festival.eventName, festival.id);
});

test('a map left open past midnight has no filter set', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'the count is on the button that opens the filters');
  await page.clock.install();
  await page.goto('/map');
  const filters = page.getByRole('button', { name: /^Filters/ });
  await expect(page.getByText('39 concerts found')).toBeAttached();
  await page.clock.setSystemTime(Date.now() + 86400_000);
  await filters.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(filters).toHaveText('Filters');
});

test('an area of the map without concerts lists none', async ({ page, isMobile }) => {
  await page.goto('/map');
  const count = isMobile ? page.getByRole('button', { name: /^List/ }) : page.getByText(/in this area$/);
  const none = isMobile ? 'List(0)' : '0 concerts in this area';
  await expect(count).not.toHaveText(none);
  const map = await box(page.locator('.leaflet-container'));
  // To the west: the ocean.
  await expect(async () => {
    await page.mouse.move(map.x + 20, map.y + map.height / 2);
    await page.mouse.down();
    await page.mouse.move(map.x + map.width - 20, map.y + map.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect(count).toHaveText(none, { timeout: 1000 });
  }).toPass();
});

test('a list that loads after the map leaves no concert out of view (#331)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'on a phone the list is over the map, not beside it');
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  let asked!: () => void;
  const list = new Promise<void>((resolve) => (asked = resolve));
  await page.route('**/_next/static/chunks/**/*.js', async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes('at selected location')) {
      asked();
      await held;
    }
    await route.fulfill({ response });
  });
  await page.goto('/map', { waitUntil: 'commit' }); // `load` may wait for the list
  await list;
  // The map has opened with the list's place, too.
  await expect(page.locator('.custom-cluster-icon').first()).toBeVisible();
  const map = page.locator('.leaflet-container');
  const { width } = await box(map);
  await expect(page.getByRole('textbox', { name: 'Search concerts' })).toHaveCount(0);
  answer();
  await expect(page.getByRole('textbox', { name: 'Search concerts' })).toBeVisible();
  expect((await box(map)).width).toBeLessThan(width);
  // Where the markers are, first: for a moment the list still counts what the wider map showed.
  const outside = () =>
    map.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return [...el.querySelectorAll('.custom-cluster-icon, .custom-concert-marker')].filter((marker) => {
        const at = marker.getBoundingClientRect();
        return at.left < left || at.right > right || at.top < top || at.bottom > bottom;
      }).length;
    });
  await expect.poll(outside, 'markers outside the map').toBe(0);
  // All but the one without coordinates.
  await expect(page.getByText(/in this area$/)).toHaveText('38 concerts in this area');
});

test.describe('a map that changes its size', () => {
  /** Two concerts: Paris and İstanbul. */
  const TWO = '/map?period=14&lens=saved';
  const sizes = (isMobile: boolean) =>
    isMobile ? [{ width: 390, height: 844 }, { width: 844, height: 390 }] : [{ width: 1440, height: 900 }, { width: 1024, height: 768 }];
  const istanbul = (page: Page) => page.getByRole('button', { name: 'Glass Cathedral - European Tour' });
  /** How far a marker is from the middle of the map: another zoom or another middle changes it, another size alone doesn't. */
  const fromMiddle = async (page: Page, of = istanbul(page)) => {
    const [map, marker] = await Promise.all([box(page.locator('.leaflet-container')), box(of)]);
    return { x: marker.x + marker.width / 2 - map.x - map.width / 2, y: marker.y + marker.height / 2 - map.y - map.height / 2 };
  };
  const awayFrom = async (page: Page, place: { x: number; y: number }, of = istanbul(page)) => {
    const now = await fromMiddle(page, of);
    return Math.hypot(now.x - place.x, now.y - place.y);
  };
  const open = async (page: Page, size: { width: number; height: number }, url = TWO, concerts = 2) => {
    await page.setViewportSize(size);
    await page.goto(url);
    // On a computer the list is there too, beside the map.
    if (size.width >= 1024) await expect(page.getByText(`${concerts} concerts in this area`)).toBeVisible();
    else await expect(page.getByRole('button', { name: /^List/ })).toHaveText(`List(${concerts})`);
    // The list may count the concerts before the map has them. Then it takes its size, and groups glide to their places.
    await expect(page.locator('.leaflet-marker-icon').first()).toBeAttached();
    const gliding = () =>
      page.locator('.leaflet-container').evaluate(async (map) => {
        await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
        return map.getAnimations({ subtree: true }).length;
      });
    await expect.poll(gliding, 'animations on the map').toBe(0);
  };

  test('shows the concerts as if it had opened with that size', async ({ page, isMobile }) => {
    const [before, after] = sizes(isMobile);
    await open(page, after);
    const there = await fromMiddle(page);
    await open(page, before);
    expect(await awayFrom(page, there), 'the two sizes need another zoom').toBeGreaterThan(20);
    await page.setViewportSize(after);
    await expect.poll(() => awayFrom(page, there)).toBeLessThan(3);
  });

  for (const by of ['zoom', 'hand']) {
    test(`stays where the user has moved it, by ${by}`, async ({ page, isMobile }) => {
      const [before, after] = sizes(isMobile);
      await open(page, before);
      const opened = await fromMiddle(page);
      if (by === 'zoom') {
        await page.getByRole('button', { name: 'Zoom out' }).click();
        await expect.poll(() => awayFrom(page, opened)).toBeGreaterThan(20);
        await expect(page.locator('.leaflet-zoom-anim')).toHaveCount(0);
      } else {
        const map = await box(page.locator('.leaflet-container'));
        await page.mouse.move(map.x + 20, map.y + map.height / 2);
        await page.mouse.down();
        await page.mouse.move(map.x + 20, map.y + map.height / 2 + 60, { steps: 4 });
        await page.waitForTimeout(100); // a still hand: the map doesn't slide on
        await page.mouse.up();
        expect(await awayFrom(page, opened)).toBeGreaterThan(20);
      }
      const left = await fromMiddle(page);
      await page.setViewportSize(after);
      await expect.poll(() => awayFrom(page, left)).toBeLessThan(3);
    });
  }

  /** Three concerts in İstanbul, two in Tbilisi. */
  const FIVE = '/map?cc=tr,ge';
  const three = (page: Page) => page.getByRole('button', { name: '3 concerts', exact: true });
  /** Clicks the group of three, and its concerts are around it. */
  const spreadOut = async (page: Page) => {
    // For a moment after the map has opened, while its groups are being put together, a click does nothing.
    await expect(async () => {
      if ((await three(page).getAttribute('aria-expanded')) !== 'true') await three(page).click();
      expect(await three(page).getAttribute('aria-expanded')).toBe('true');
    }).toPass();
    await expect(page.locator('.custom-concert-marker')).toHaveCount(3);
  };

  test('stays where it is while the concerts of one place are spread out', async ({ page, isMobile }) => {
    const [before, sideways] = sizes(isMobile);
    // Another zoom would fit there, and the group is still in view.
    const after = isMobile ? sideways : { width: 1150, height: 800 };
    await open(page, before, FIVE, 5);
    const opened = await fromMiddle(page, three(page));
    await spreadOut(page);
    await page.setViewportSize(after);
    await expect.poll(() => awayFrom(page, opened, three(page))).toBeLessThan(3);
    await expect(page.locator('.custom-concert-marker')).toHaveCount(3);
    await expect(three(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(three(page)).toBeInViewport();
  });

  test('shows the concerts again when those spread out would be outside it', async ({ page, isMobile }) => {
    const [before, after] = isMobile ? sizes(true).reverse() : sizes(false);
    await open(page, after, FIVE, 5);
    const there = await fromMiddle(page, three(page));
    await open(page, before, FIVE, 5);
    await spreadOut(page);
    await page.setViewportSize(after);
    // With another zoom comes another group; for a moment the old one is there, too.
    await expect(async () => {
      expect(await three(page).count()).toBe(1);
      expect(await awayFrom(page, there, three(page))).toBeLessThan(3);
    }).toPass();
  });

  test('stays where it is while a popup is open', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'beside the list the map is so narrow that it moves to show the popup');
    await open(page, { width: 1000, height: 800 });
    const opened = await fromMiddle(page);
    await istanbul(page).click();
    const popup = page.locator('.leaflet-popup');
    await expect(popup).toBeVisible();
    await page.waitForFunction(() => !document.querySelector('.leaflet-pan-anim'));
    expect(await awayFrom(page, opened), 'there was room for the popup').toBeLessThan(3);
    await page.setViewportSize({ width: 700, height: 1000 });
    await expect.poll(() => awayFrom(page, opened)).toBeLessThan(3);
    await expect(popup).toBeVisible();
  });

  test('stays where it is while a popup is open that is cut off at its edge', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'a phone that is turned');
    const [before, after] = sizes(true);
    await open(page, before, '/map?cc=at,pl,ro', 6);
    // Above the middle of the map: held sideways, there is no room for the whole popup over it.
    const krakow = page.getByRole('button', { name: 'Ashen Meridian - Hollow Sun Tour' }).last();
    const opened = await fromMiddle(page, krakow);
    await krakow.click();
    const popup = page.locator('.leaflet-popup');
    await expect(popup).toContainText('Kraków');
    await page.waitForFunction(() => !document.querySelector('.leaflet-pan-anim'));
    expect(await awayFrom(page, opened, krakow), 'there was room for the popup').toBeLessThan(3);
    await page.setViewportSize(after);
    await expect.poll(() => awayFrom(page, opened, krakow)).toBeLessThan(3);
    const [map, shown] = [await box(page.locator('.leaflet-container')), await box(popup)];
    expect(shown.y + shown.height / 2, 'its upper half is cut off').toBeLessThan(map.y);
    await expect(popup.getByRole('link', { name: 'View details' })).toBeInViewport();
  });

  test('shows the concerts again when an open popup would be outside it', async ({ page, isMobile }) => {
    test.skip(isMobile, 'only beside the list the map gets so much narrower');
    const after = { width: 1024, height: 768 };
    await open(page, after);
    const there = await fromMiddle(page);
    await open(page, { width: 1920, height: 1000 });
    const opened = await fromMiddle(page);
    await istanbul(page).click();
    await expect(page.locator('.leaflet-popup')).toBeVisible();
    await page.waitForFunction(() => !document.querySelector('.leaflet-pan-anim'));
    expect(await awayFrom(page, opened), 'there was room for the popup').toBeLessThan(3);
    await page.setViewportSize(after);
    await expect.poll(() => awayFrom(page, there)).toBeLessThan(3);
  });
});

test('the map names GeoNames, whose places the app knows', async ({ page }) => {
  await page.goto('/map');
  await expect(page.getByRole('link', { name: 'GeoNames' })).toHaveAttribute('href', 'https://www.geonames.org');
});
