/** The calendar's past months: what was there is loaded when a month is opened (#140). */
import type { Page } from '@playwright/test';
import { concertId, expect, noSeriousProblems, ofTheirArtists, prisma, sideways, test, type Account } from './fixtures';

const DAY = 86400;
const PAST = '**/api/concerts/past?*';
const TODAY = Math.floor(Date.now() / 1000 / DAY) * DAY;

const say = (seconds: number, options: Intl.DateTimeFormatOptions) => new Date(seconds * 1000).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const monthOf = (seconds: number) => say(seconds, { month: 'long', year: 'numeric' });
/** The month `by` months before the one of that day. */
const monthBefore = (seconds: number, by: number) => {
  const day = new Date(seconds * 1000);
  return monthOf(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - by) / 1000);
};

/** The oldest concert of the seed, 30 days ago: Iron Lullaby in Tbilisi. */
async function oldest(user: Account) {
  const concert = await prisma.concert.findFirstOrThrow({ where: ofTheirArtists(user), orderBy: { dateStart: 'asc' } });
  const all = await prisma.concert.findMany({ where: ofTheirArtists(user), select: { dateStart: true } });
  return { ...concert, month: monthOf(concert.dateStart), inMonth: all.filter((c) => monthOf(c.dateStart) === monthOf(concert.dateStart)).length };
}

/** The browser is two days ahead: 32 days ago is never in this month. */
const twoDaysAhead = (page: Page) => page.clock.setFixedTime((TODAY + 2 * DAY + DAY / 2) * 1000);

const list = (page: Page, heading: string) => page.getByRole('heading', { level: 2, name: heading, exact: true });
const loading = (page: Page) => page.getByText('Loading past concerts…');
const previous = (page: Page) => page.getByRole('button', { name: 'Previous month' }).click();
/** Back to a month by its button, as often as it takes. */
async function backTo(page: Page, month: string) {
  const short = month.replace(/^(...)\w*/, '$1');
  const open = page.getByRole('heading', { level: 2, name: /^[A-Z][a-z]+ \d{4}$/ });
  for (let i = 0; i < 3; i++) {
    const shown = await open.innerText();
    if ([month, short].includes(shown)) break;
    await previous(page);
    // The month is there a moment after the click: read too early, it would be one click too many.
    await expect.poll(() => open.innerText()).not.toBe(shown);
  }
  await expect(open).toHaveText(new RegExp(`${month}|${short}`));
}
const dayOf = (page: Page, seconds: number) => page.getByRole('button', { name: new RegExp(`^${new Date(seconds * 1000).getUTCDate()} ${say(seconds, { month: 'long' })}\\b`) });

test('a month that is over shows what was there', async ({ page, user }) => {
  const { id, dateStart, month, inMonth } = await oldest(user);
  await twoDaysAhead(page);
  await page.goto('/calendar');
  await expect(page.getByRole('heading', { name: /^Upcoming Concerts/ })).toBeVisible();
  await backTo(page, month);
  await expect(list(page, `Concerts in ${month} (${inMonth})`)).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Upcoming Concerts/ })).toHaveCount(0);
  const day = dayOf(page, dateStart);
  await expect(day).toHaveAccessibleName(/: 1 concert, Iron Lullaby$/);
  const concert = page.getByRole('link', { name: /Iron Lullaby.*Tbilisi/ });
  await expect(concert).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await noSeriousProblems(page);

  await day.click();
  await expect(list(page, `Concerts on ${say(dateStart, { month: 'long', day: 'numeric', year: 'numeric' })}`)).toBeVisible();
  // Nobody sells tickets for it any more.
  await expect(page.getByRole('link', { name: 'View Event' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tickets' })).toHaveCount(0);

  // Another month: its own list, not the day's. Nothing was there.
  await previous(page);
  await previous(page);
  await expect(list(page, `Concerts in ${monthBefore(dateStart, 2)} (0)`)).toBeVisible();
  await expect(page.getByText('No concerts.', { exact: true })).toBeVisible();

  // Every month is asked for once.
  const asked: string[] = [];
  page.on('request', (r) => r.url().includes('/api/concerts/past') && asked.push(r.url()));
  await page.getByRole('button', { name: 'Next month' }).click();
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(concert).toBeVisible();
  expect(asked).toEqual([]);
  await concert.click();
  await expect(page).toHaveURL(`/concerts/${id}`);
});

const past = (page: Page) => page.getByRole('link', { name: /Iron Lullaby.*Tbilisi/ });
for (const [what, queries] of [
  ['the country and the search', [['cc=ge', true], ['cc=tr', false], ['q=iron', true], ['q=glass', false]]],
  ['favorites, quick views and weekends', [['fav=1', true], ['lens=saved', true], ['lens=near', false], ['wknd=1', 'on a weekend']]],
] as const) test(`the filters hold in a month that is over: ${what}`, async ({ page, user }) => {
  const { id, dateStart, month } = await oldest(user);
  expect((await page.request.patch(`/api/concerts/${id}`, { data: { status: 'GOING' } })).ok()).toBe(true);
  await prisma.userArtist.updateMany({ where: { userId: user.id, artist: { name: 'Iron Lullaby' } }, data: { favorite: true } });
  const weekend = [0, 5, 6].includes(new Date(dateStart * 1000).getUTCDay());
  await twoDaysAhead(page);
  for (const [query, when] of queries) {
    const passes = when === 'on a weekend' ? weekend : when;
    await page.goto(`/calendar?${query}`);
    await backTo(page, month);
    await expect(page.getByRole('heading', { level: 2, name: new RegExp(`^Concerts in ${month} \\(`) }), query).toBeVisible();
    await expect(past(page), query).toHaveCount(passes ? 1 : 0);
    await expect(dayOf(page, dateStart), query).toHaveAccessibleName(passes ? /: 1 concert, Iron Lullaby \(going\)$/ : /^\d+ [A-Z][a-z]+$/);
  }
});

test('a filter is chosen in a month that is over, with a count of what it has, and off again where nothing is left', async ({ page, isMobile, user }) => {
  const { dateStart, month } = await oldest(user);
  await twoDaysAhead(page);
  await page.goto('/calendar');
  await backTo(page, month);
  const filters = page.getByRole('button', { name: /^Filters/ });
  const country = (name: string) => page.getByRole('group', { name: 'Countries' }).getByRole('button', { name: new RegExp(`^${name}`) });
  if (isMobile) await filters.click();
  await expect(country('Georgia')).toHaveText('Georgia1');
  await expect(country('Turkey')).toHaveText('Turkey0');
  await country('Turkey').click();
  if (isMobile) await page.getByRole('button', { name: 'Show 0 concerts' }).click();
  await expect(page.getByText('No concerts match.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(past(page)).toBeVisible();
  // Only the month is left.
  await expect(page).toHaveURL(`/calendar?month=${new Date(dateStart * 1000).toISOString().slice(0, 7)}`);
});

test('a past month that takes long says so, and one that fails can be tried again', async ({ page, allowErrors, user }) => {
  allowErrors(/500|Failed to load past concerts/);
  const { dateStart, month, inMonth } = await oldest(user);
  await twoDaysAhead(page);
  await page.goto('/calendar');
  await expect(loading(page)).toHaveCount(0);

  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  let failing = true;
  await page.route(PAST, async (route) => {
    await held;
    await (failing ? route.fulfill({ status: 500, json: { error: 'no' } }) : route.continue());
  });
  await backTo(page, month);
  await expect(loading(page)).toBeInViewport();
  await expect(list(page, `Concerts in ${month}`)).toBeVisible();
  // It can't be said yet that nothing was there.
  await expect(page.getByText('No concerts.', { exact: true })).toHaveCount(0);
  answer();
  const alert = page.getByRole('alert').filter({ hasText: "Couldn't load past concerts." });
  await expect(alert).toBeInViewport();
  await expect(loading(page)).toHaveCount(0);
  await noSeriousProblems(page);

  // Still down, then up again.
  await alert.getByRole('button', { name: 'Try again' }).click();
  await expect(alert).toBeVisible();
  failing = false;
  await alert.getByRole('button', { name: 'Try again' }).click();
  await expect(list(page, `Concerts in ${month} (${inMonth})`)).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(dayOf(page, dateStart)).toHaveAccessibleName(/: 1 concert, Iron Lullaby$/);

  // A month that failed is asked for again when it is opened again.
  failing = true;
  await previous(page);
  await expect(alert).toBeVisible();
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(alert).toHaveCount(0);
  failing = false;
  await previous(page);
  await expect(page.getByRole('heading', { level: 2, name: new RegExp(`^Concerts in ${monthBefore(dateStart, 1)} \\(\\d+\\)$`) })).toBeVisible();
});

test('the past months are there for someone with nothing ahead', async ({ page, user }) => {
  const { id, month } = await oldest(user);
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  await prisma.userConcert.deleteMany({ where: { userId: user.id } });
  await twoDaysAhead(page);
  await page.goto('/calendar');
  await expect(page.getByRole('heading', { name: 'No matching concerts yet' })).toBeVisible();

  expect((await page.request.patch(`/api/concerts/${id}`, { data: { status: 'GOING' } })).ok()).toBe(true);
  await page.goto('/calendar');
  await expect(list(page, 'Upcoming Concerts (0)')).toBeVisible();
  await expect(page.getByText('No upcoming concerts.', { exact: true })).toBeVisible();
  await backTo(page, month);
  await expect(list(page, `Concerts in ${month} (1)`)).toBeVisible();
});

test('a month of the calendar from the server: the days asked for, six weeks at most', async ({ page }) => {
  const ask = (from: number | string, before: number) => page.request.get(`/api/concerts/past?from=${from}&before=${before}`);
  const ids = async (from: number, before: number) => {
    const { concerts } = (await (await ask(from, before)).json()) as { concerts: { id: number }[] };
    return concerts.map((c) => c.id);
  };
  const [iron, berlin, praha] = [await concertId('Iron Lullaby', 'Tbilisi'), ...(await prisma.concert.findMany({ where: { eventName: 'Northlane Ghosts - Coastline' }, orderBy: { dateStart: 'asc' } })).map((c) => c.id)];
  const { dateStart } = await prisma.concert.findUniqueOrThrow({ where: { id: berlin } });
  // `from` is one of the days, `before` is not.
  expect(await ids(dateStart - 21 * DAY, dateStart + 2 * DAY)).toEqual([iron, berlin]);
  expect(await ids(dateStart - 20 * DAY, dateStart + 3 * DAY)).toEqual([berlin, praha]);
  for (const [from, before] of [[dateStart, dateStart], [dateStart - 43 * DAY, dateStart], [dateStart + 60, dateStart + DAY], ['', dateStart], ['x', dateStart]] as const) {
    expect((await ask(from, before)).status(), `${from}..${before}`).toBe(400);
  }
  expect((await ask(dateStart - 42 * DAY, dateStart)).status()).toBe(200);
  // Only what the calendar shows (#267)
  expect(await (await ask(dateStart, dateStart + DAY)).text()).not.toMatch(/ticketLinks|performers|latitude/);
});
