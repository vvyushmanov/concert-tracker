/** Concerts, Calendar and Map have one filter state (#13): what is chosen on one page holds on the others. */
import type { Page } from '@playwright/test';
import { concertId, expect, goToArtists, noSeriousProblems, ofTheirArtists, opener, panel, prisma, row, sideways, test } from './fixtures';

const DAY = 86400;
const PAGES = ['Concerts', 'Calendar', 'Map'] as const;
type PageName = (typeof PAGES)[number];

/** By the main navigation: at the top on a computer, at the bottom on a phone. */
const link = (page: Page, to: PageName) =>
  page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).getByRole('link', { name: to });
const go = (page: Page, to: PageName) => link(page, to).click();

/** The page is there, and shows this many upcoming concerts. */
async function shows(page: Page, where: PageName, count: number) {
  await expect(page).toHaveURL((url) => url.pathname === { Concerts: '/', Calendar: '/calendar', Map: '/map' }[where]);
  if (where === 'Concerts') await expect(page.getByRole('article')).toHaveCount(count);
  if (where === 'Calendar') await expect(page.getByRole('heading', { name: `Upcoming Concerts (${count})` })).toBeVisible();
  if (where === 'Map') await expect(page.getByText(new RegExp(`^${count} concerts found`))).toBeAttached();
}

const filtersButton = (page: Page) => page.getByRole('button', { name: /^Filters/ });
/** A user with a mark on one concert, who may be a friend. */
async function someone(name: string, of: { id: number }, concertId: number, friends: boolean) {
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const made = await prisma.user.create({
    data: { username: `ui-${name}-${of.id}`, hashedPassword: '-', ...stamps, concerts: { create: { concertId, status: 'GOING', ...stamps } } },
  });
  if (friends) await prisma.friendship.create({ data: { userId: made.id, friendId: of.id, status: 'ACCEPTED', ...stamps } });
  return made;
}

/** The filters of the page: on a phone in a sheet, which `use` leaves open. */
async function inFilters(page: Page, isMobile: boolean, use: () => Promise<void>) {
  if (isMobile) await filtersButton(page).click();
  await use();
  if (isMobile) await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeHidden();
}
/** The list beside the map is a chunk of its own: until it is there the timeline is wider, and its ends are elsewhere. */
const listBesideMap = (page: Page) => expect(page.getByRole('textbox', { name: 'Search concerts' })).toBeVisible();
/** How many concerts the map found, once it says what `text` is about: the number belongs to those filters. */
async function foundOnMap(page: Page, text: RegExp) {
  const found = page.getByText(/^\d+ concerts found/);
  await expect(found).toHaveText(text);
  return parseInt(await found.innerText(), 10);
}
const country = (page: Page, name: string) => page.getByRole('group', { name: 'Countries' }).getByRole('button', { name: new RegExp(`^${name}`) });

test('a filter chosen on one page holds on the others, until it is reset', async ({ page, isMobile }) => {
  await page.goto('/');
  await inFilters(page, isMobile, () => country(page, 'Turkey').click());
  await shows(page, 'Concerts', 3);

  await go(page, 'Calendar');
  await shows(page, 'Calendar', 3);
  if (isMobile) await expect(filtersButton(page)).toHaveText('Filters(1)');
  let both = 3;
  await inFilters(page, isMobile, async () => {
    await expect(country(page, 'Turkey')).toHaveAttribute('aria-pressed', 'true');
    both += parseInt((await country(page, 'Austria').innerText()).replace(/\D/g, ''), 10);
    await country(page, 'Austria').click();
  });
  await shows(page, 'Calendar', both);

  await go(page, 'Map');
  await shows(page, 'Map', both);
  await inFilters(page, isMobile, () => page.getByRole('button', { name: 'Saved', exact: true }).click());
  const saved = await foundOnMap(page, /Saved only/);
  expect(saved).toBeLessThan(both);

  await go(page, 'Concerts');
  await shows(page, 'Concerts', saved);
  await expect(page.locator('[data-lens=saved]')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await shows(page, 'Concerts', saved);

  // Back is the page before, with the same filters.
  await page.goBack();
  await shows(page, 'Map', saved);
  if (isMobile) await filtersButton(page).click();
  await page.getByRole('button', { name: isMobile ? 'Reset' : 'Clear All Filters' }).click();
  await page.keyboard.press('Escape');
  for (const where of ['Concerts', 'Calendar'] as const) {
    await go(page, where);
    await shows(page, where, 39);
  }
  await expect(page).toHaveURL('/calendar');
});

test('favorite artists are chosen from the filters (#15)', async ({ page, isMobile }) => {
  await page.goto('/');
  await shows(page, 'Concerts', 39);
  if (isMobile) await filtersButton(page).click();
  // Without a favorite the filter would only empty the page: it leads to where they are chosen.
  await page.getByRole('link', { name: 'Choose favorite artists' }).click();
  await expect(page).toHaveURL('/artists?show=favorites');
  await expect(page.getByText('No favorites yet.')).toBeVisible();
  await page.getByRole('button', { name: /^With concerts/ }).click();
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Favorite: Vow of Salt' }).click();
  expect((await saved).ok()).toBe(true);
  await go(page, 'Concerts');
  await inFilters(page, isMobile, () => page.getByRole('button', { name: 'Favorite artists', exact: true }).click());
  await shows(page, 'Concerts', 12);
});

const likesVowOfSalt = (user: { id: number }) => prisma.userArtist.updateMany({ where: { userId: user.id, artist: { name: 'Vow of Salt' } }, data: { favorite: true } });

test('favorite artists are a filter of the list, on and off (#15)', async ({ page, isMobile, user }) => {
  // They support Ashen Meridian on tour, and play one festival: named all the same.
  await likesVowOfSalt(user);
  await page.goto('/');
  const chip = page.getByRole('button', { name: 'Favorite artists', exact: true });
  await inFilters(page, isMobile, () => chip.click());
  await shows(page, 'Concerts', 12);
  await expect(page).toHaveURL('/?fav=1');
  const wien = opener(row(page, 'Ashen Meridian', 'Wien'));
  await expect(wien).toHaveText(/^Vow of Salt · Ashen Meridian/);
  await wien.click();
  await expect(panel(page).getByRole('heading', { level: 2 }).first()).toHaveText(/^Vow of Salt · Ashen Meridian/);
  await page.goBack();
  await expect(panel(page)).toBeHidden();

  await page.getByRole('button', { name: 'Remove filter Favorite artists' }).click();
  await shows(page, 'Concerts', 39);
  await expect(page).toHaveURL('/');
  await inFilters(page, isMobile, () => chip.click());
  await shows(page, 'Concerts', 12);
});

test('favorite artists are a filter of the calendar and the map, too (#15)', async ({ page, isMobile, user }) => {
  await likesVowOfSalt(user);
  await page.goto('/?fav=1');
  await shows(page, 'Concerts', 12);
  const chip = page.getByRole('button', { name: 'Favorite artists', exact: true });

  await go(page, 'Calendar');
  await shows(page, 'Calendar', 12);
  await expect(page.getByRole('link', { name: /Vow of Salt.*Hollow Sun Tour.*Wien/ })).toBeVisible();
  await noSeriousProblems(page);

  await go(page, 'Map');
  expect(await foundOnMap(page, /Favorite artists/)).toBe(12);
  if (isMobile) await page.getByRole('button', { name: /^List/ }).click();
  await expect(page.getByRole('img', { name: 'Favorite:' }).first()).toBeVisible();
  await noSeriousProblems(page);
  if (isMobile) await page.keyboard.press('Escape');

  await inFilters(page, isMobile, () => chip.click());
  await shows(page, 'Map', 39);
});

test('a festival with many favorites names three of them on the calendar and the map', async ({ page, isMobile, user }) => {
  const names = ['Glass Cathedral', 'Northlane Ghosts', 'Saint Voltage', 'Hollow Kin'];
  const { count } = await prisma.userArtist.updateMany({ where: { userId: user.id, artist: { name: { in: names } } }, data: { favorite: true } });
  expect(count).toBe(4);
  const plays = await prisma.userArtist.findMany({ where: { userId: user.id, favorite: true }, orderBy: { playcount: 'desc' }, select: { artist: { select: { name: true } } } });
  const three = `${plays.slice(0, 3).map((p) => p.artist.name).join(' · ')} +1`;

  await page.goto('/calendar?q=rust+valley');
  await shows(page, 'Calendar', 1);
  await expect(page.getByRole('link').filter({ hasText: 'Rust Valley Open Air' }).filter({ hasText: three })).toBeVisible();
  await go(page, 'Map');
  await shows(page, 'Map', 1);
  if (isMobile) await page.getByRole('button', { name: /^List/ }).click();
  await expect(page.getByText(three, { exact: true }).filter({ visible: true })).toBeVisible();
});

test('the search is the same on all three pages', async ({ page, isMobile }) => {
  await page.goto('/calendar');
  // Typed letter by letter, as people do.
  await inFilters(page, isMobile, () => page.getByRole('combobox', { name: 'Search' }).pressSequentially('glass cath'));
  await shows(page, 'Calendar', 7);
  await go(page, 'Map');
  await shows(page, 'Map', 7);
  // The map's list has a search box of its own, for the same search.
  if (isMobile) await page.getByRole('button', { name: /^List/ }).click();
  const inList = page.getByRole('textbox', { name: 'Search concerts' });
  await expect(inList).toHaveValue('glass cath');
  // Without the dot, as on most keyboards.
  await inList.fill('istanbul');
  if (isMobile) await page.keyboard.press('Escape');
  await shows(page, 'Map', 3);
  await go(page, 'Concerts');
  await expect(page.getByRole('combobox', { name: 'Search' })).toHaveValue('istanbul');
  await shows(page, 'Concerts', 3);
});

test('letters typed faster than the page is drawn all count (#199)', async ({ page, isMobile }) => {
  await page.goto('/calendar');
  await shows(page, 'Calendar', 39);
  const search = page.getByRole('combobox', { name: 'Search' });
  await inFilters(page, isMobile, async () => {
    await search.focus();
    // As on a busy page: React gets two letters before it can draw one, and has a single task for that before the next two.
    await page.evaluate(async (pairs) => {
      const task = () => new Promise((next) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = next;
        port2.postMessage(null);
      });
      for (const [first, second] of pairs) {
        document.execCommand('insertText', false, first);
        await null;
        document.execCommand('insertText', false, second);
        await task();
      }
    }, ['gl', 'as', 's ', 'ca', 'th']);
    await expect(page).toHaveURL('/calendar?q=glass+cath');
    await expect(search).toHaveValue('glass cath');
  });
  await shows(page, 'Calendar', 7);
});

test('Back from a concert opened right after a letter has the search with that letter (#199)', async ({ page }) => {
  await page.goto('/?q=gl');
  const found = await page.getByRole('article').count();
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Search' });
  await search.focus();
  // Before the page is drawn with it.
  await page.evaluate(async () => {
    document.execCommand('insertText', false, 'g');
    await null;
    document.execCommand('insertText', false, 'l');
    for (let i = 0; i < 20; i++) await null;
    document.querySelector<HTMLElement>('[data-concert-open]')!.click();
  });
  await expect(panel(page)).toBeVisible();
  await page.goBack();
  await expect(panel(page)).toBeHidden();
  await expect(page).toHaveURL('/?q=gl');
  await expect(search).toHaveValue('gl');
  await expect(page.getByRole('article')).toHaveCount(found);
});

test('the filters are still there after an artist or a concert', async ({ page, isMobile }) => {
  await page.goto('/');
  await inFilters(page, isMobile, () => country(page, 'Turkey').click());
  await shows(page, 'Concerts', 3);
  await goToArtists(page);
  await expect(page).toHaveURL('/artists');
  await go(page, 'Map');
  await expect(page).toHaveURL('/map?cc=tr');

  // As the map's popup does: the concert's page is loaded anew.
  await page.goto(`/concerts/${await concertId('Glass Cathedral', 'İstanbul')}`);
  await page.getByRole('link', { name: 'Back to concerts' }).click();
  await expect(page).toHaveURL('/?cc=tr');
  await shows(page, 'Concerts', 3);

  await page.goto('/settings');
  await expect(link(page, 'Concerts')).toHaveAttribute('href', '/?cc=tr'); // the server doesn't know the filters
  await go(page, 'Concerts');
  await expect(page).toHaveURL('/?cc=tr');
});

test('a notification opens its concert over the list as it was', async ({ page, user }) => {
  // Not one of those in Turkey.
  const id = await concertId('Saint Voltage', 'Lyon');
  const message = 'No longer listed: Saint Voltage - Tour, Lyon.';
  await prisma.notification.create({ data: { userId: user.id, type: 'CONCERT_GONE', concertId: id, message, createdAt: Math.floor(Date.now() / 1000) } });
  await page.goto('/calendar?cc=tr');
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await page.getByRole('button', { name: /^No longer listed: Saint Voltage/ }).click();
  await expect(page).toHaveURL(`/?cc=tr&concert=${id}`);
  await expect(panel(page).getByRole('heading', { name: 'Saint Voltage' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/?cc=tr');
  await shows(page, 'Concerts', 3);

  await page.goto('/notifications');
  await page.getByText(message).click();
  await expect(page).toHaveURL(`/?cc=tr&concert=${id}`);
});

test('signing out forgets the filters', async ({ page, user, isMobile }) => {
  await page.goto('/?cc=tr');
  await shows(page, 'Concerts', 3);
  await page.getByRole('button', { name: isMobile ? 'More' : /^Account: / }).click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL('/login');
  // To a page without filters: one of the three would overwrite what the tab remembers.
  await page.goto('/login?callbackUrl=/artists');
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/artists');
  await go(page, 'Map');
  await expect(page).toHaveURL('/map');
  await shows(page, 'Map', 39);
});

test('past concerts are shown on the calendar and on the list', async ({ page, user }) => {
  // The browser is some days ahead, on the day after a concert, and in the same month.
  const all = await prisma.concert.findMany({ where: ofTheirArtists(user), orderBy: { dateStart: 'asc' }, include: { cityMapping: true } });
  const month = (t: number) => new Date(t * 1000).toISOString().slice(0, 7);
  const last = all.find((c) => c.dateStart * 1000 > Date.now() && month(c.dateStart) === month(c.dateStart + DAY))!;
  const today = last.dateStart + DAY;
  const ended = all.filter((c) => c.dateEnd < today);
  const past = ended.filter((c) => month(c.dateStart) === month(today)).length;
  await page.clock.setFixedTime((today + DAY / 2) * 1000);

  await page.goto('/calendar');
  const over = page.getByRole('region', { name: 'Past Concerts' }).getByRole('link').filter({ hasText: last.eventName }).filter({ hasText: last.cityMapping.originalCity });
  await shows(page, 'Calendar', all.length - ended.length);
  await expect(over).toHaveCount(0);
  await page.getByRole('button', { name: `Show Past (${past})` }).click();
  await expect(page).toHaveURL('/calendar?past=1');
  await expect(over).toBeVisible();
  // Under all the upcoming ones, so the button leads there.
  await expect(page.getByRole('heading', { name: 'Past Concerts', exact: true })).toBeInViewport();
  await expect(page.getByRole('heading', { name: 'Past Concerts', exact: true })).toBeFocused();
  await noSeriousProblems(page);
  await go(page, 'Concerts');
  await expect(row(page, last.eventName.split(' - ')[0], last.cityMapping.originalCity)).toBeVisible();
  await go(page, 'Calendar');
  await page.getByRole('button', { name: `Hide Past (${past})` }).click();
  await expect(page).toHaveURL('/calendar');
  await expect(over).toHaveCount(0);
});

test('where the filters leave nothing, one tap takes them off', async ({ page }) => {
  for (const [path, where] of [['/calendar', 'Calendar'], ['/map', 'Map']] as const) {
    await page.goto(`${path}?q=nobody+is+called+this&cc=tr`);
    await shows(page, where, 0);
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await expect(page).toHaveURL(path);
    await shows(page, where, 39);
  }
});

test("what only one page has a control for waits in the link, and the others' Reset leaves it", async ({ page, isMobile }) => {
  await page.goto('/?when=30&sort=recent');
  const month = await page.getByRole('article').count();
  expect(month).toBeLessThan(39);
  // The calendar has its months, the map its timeline.
  await go(page, 'Calendar');
  await shows(page, 'Calendar', 39);
  if (isMobile) await expect(filtersButton(page)).toHaveText('Filters');
  await go(page, 'Map');
  await shows(page, 'Map', 39);
  await inFilters(page, isMobile, async () => {
    await page.getByRole('button', { name: 'Next Week' }).click();
    // Nothing there this week, and still to be chosen.
    await expect(country(page, 'Turkey')).toHaveText('Turkey0');
    await country(page, 'Turkey').click();
  });
  if (isMobile) {
    await expect(filtersButton(page)).toHaveText('Filters(2)');
    await filtersButton(page).click();
  }
  await page.getByRole('button', { name: isMobile ? 'Reset' : 'Clear All Filters' }).click();
  await page.keyboard.press('Escape');
  await shows(page, 'Map', 39);
  await go(page, 'Concerts');
  await expect(page).toHaveURL('/?when=30&sort=recent');
  await shows(page, 'Concerts', month);
});

for (const query of ['lens=near', 'wknd=1', 'lens=saved&wknd=1']) {
  test(`quick views and weekends leave the same concerts on each page: ${query}`, async ({ page }) => {
    await page.goto(`/?${query}`);
    const count = await page.getByRole('article').count();
    expect(count, query).toBeGreaterThan(0);
    expect(count, query).toBeLessThan(39);
    for (const where of ['Calendar', 'Map'] as const) {
      await go(page, where);
      await shows(page, where, count);
    }
  });
}

test('a map opened with a filter widens when it is taken off, until someone moves it', async ({ page, isMobile }) => {
  await page.goto('/map?cc=tr');
  await shows(page, 'Map', 3);
  const inView = isMobile ? page.getByRole('button', { name: /^List/ }) : page.getByText(/^\d+ concerts? in this area$/);
  const listed = (n: number) => (isMobile ? `List(${n})` : `${n} concerts in this area`);
  await expect(inView).toHaveText(listed(3));
  await inFilters(page, isMobile, () => country(page, 'Turkey').click());
  // All but the one without coordinates.
  await expect(inView).toHaveText(listed(38));

  await page.goto('/map?cc=tr');
  await expect(inView).toHaveText(listed(3));
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await inFilters(page, isMobile, () => country(page, 'Turkey').click());
  await shows(page, 'Map', 39);
  await expect(inView).not.toHaveText(listed(38));
});

test('the period of the map is in its link', async ({ page, isMobile }) => {
  const days = (n: number) => new Date((Math.floor(Date.now() / 1000 / DAY) + n) * DAY * 1000).toISOString().slice(0, 10);
  await page.goto('/map');
  await inFilters(page, isMobile, () => page.getByRole('button', { name: 'Next 2 Weeks' }).click());
  await expect(page).toHaveURL('/map?period=14');
  await inFilters(page, isMobile, async () => {
    await page.getByRole('button', { name: 'Custom Range' }).click();
    await page.getByLabel('End Date').fill(days(40));
    await page.getByLabel('Start Date').fill(days(10));
  });
  await expect(page).toHaveURL(`/map?period=${days(10)}_${days(40)}`);
  const found = page.getByText(/^\d+ concerts found/);
  await page.reload();
  await expect(found).toBeAttached();
  await expect(found).not.toHaveText(/^(0|39) /);
  if (isMobile) await filtersButton(page).click();
  await expect(page.getByLabel('Start Date')).toHaveValue(days(10));
  await expect(page.getByLabel('End Date')).toHaveValue(days(40));
});

test("a link's friends count only when they are the viewer's own", async ({ page, user, isMobile }) => {
  const friend = await someone('friend', user, await concertId('Black Orchard', 'Praha'), true);
  const stranger = await someone('stranger', user, await concertId('Black Orchard', 'Berlin'), false);

  const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
  const answer = await page.request.get(`/api/map/concerts?startDate=${today}&endDate=${today + 365 * DAY}&friendIds=${friend.id},${stranger.id}`);
  const { concerts } = (await answer.json()) as { concerts: { userInteractions: { userId: number }[] }[] };
  const people = concerts.flatMap((c) => c.userInteractions.map((ui) => ui.userId));
  expect(people).toContain(friend.id);
  expect(people).not.toContain(stranger.id);

  await page.goto(`/map?friends=${friend.id},${stranger.id}&shared=1`);
  await expect(page.getByText(/^1 concerts found • Shared only • 1 friend$/)).toBeAttached();
  await inFilters(page, isMobile, async () => {
    await expect(page.getByLabel(friend.username)).toBeChecked();
    await page.getByLabel(friend.username).click(); // uncheck() doesn't wait: the box follows the URL
    await expect(page.getByLabel(friend.username)).not.toBeChecked();
  });
  await shows(page, 'Map', 39);
});

test('"Saved" with "shared" is what both saved', async ({ page, user, isMobile }) => {
  // On the user's list, and only the friend marked it.
  const friend = await someone('friend', user, await concertId('Black Orchard', 'Praha'), true);
  await page.goto(`/map?friends=${friend.id}&shared=1`);
  await shows(page, 'Map', 1);
  const saved = () => inFilters(page, isMobile, () => page.getByRole('button', { name: 'Saved', exact: true }).click());
  await saved();
  await shows(page, 'Map', 0);
  await saved();
  expect((await page.request.patch(`/api/concerts/${await concertId('Black Orchard', 'Praha')}`, { data: { status: 'INTERESTED' } })).ok()).toBe(true);
  await page.goto(`/map?friends=${friend.id}&shared=1&lens=saved`);
  await shows(page, 'Map', 1);
});

test('friends are ticked one right after the other, and filters ask the server nothing', async ({ page, user, isMobile }) => {
  const id = await concertId('Black Orchard', 'Praha');
  const friends = [await someone('ann', user, id, true), await someone('ben', user, id, true)];
  await page.goto('/map');
  await shows(page, 'Map', 39);
  if (isMobile) await filtersButton(page).click();
  // Both before the page has drawn the first.
  await page.evaluate((names) => {
    for (const label of document.querySelectorAll('label')) if (names.includes(label.textContent!.trim())) label.querySelector('input')!.click();
  }, friends.map((f) => f.username));
  for (const friend of friends) await expect(page.getByLabel(friend.username)).toBeChecked();
  if (isMobile) await page.keyboard.press('Escape');
  await foundOnMap(page, /2 friends/);

  // The later one first, as when they were ticked in that order.
  await page.goto(`/map?friends=${friends[1].id},${friends[0].id}`);
  await foundOnMap(page, /2 friends/);
  await page.waitForLoadState('networkidle');
  const asked: string[] = [];
  page.on('request', (request) => request.url().includes('/api/map/concerts') && asked.push(request.url()));
  await inFilters(page, isMobile, async () => {
    await country(page, 'Turkey').click();
    // On a computer the map's search is over its list.
    await page.getByRole(isMobile ? 'combobox' : 'textbox', { name: 'Search' }).pressSequentially('glass');
  });
  await shows(page, 'Map', 1);
  expect(asked).toEqual([]);
});

test('a marker lists all concerts of its place, also those a filter had hidden', async ({ page, isMobile }) => {
  await page.goto('/map?cc=tr&lens=saved');
  await shows(page, 'Map', 1);
  await expect(page.locator('.custom-concert-marker')).toHaveCount(1);
  await inFilters(page, isMobile, () => page.getByRole('button', { name: 'Saved', exact: true }).click());
  await shows(page, 'Map', 3);
  // All in one hall: the group opens into its three markers. Not while they still slide into it:
  // for those 0.2 s the map ignores a click.
  const group = page.getByRole('button', { name: '3 concerts', exact: true });
  await expect(group).toHaveText('3');
  await expect(page.locator('.leaflet-cluster-anim')).toHaveCount(0);
  await group.click();
  await expect(page.locator('.custom-concert-marker')).toHaveCount(3);
  await page.getByRole('button', { name: 'Glass Cathedral - European Tour' }).click();
  await expect(page.getByText('3 concerts at selected location')).toBeAttached();
});

test('the timeline is dragged to whole days', async ({ page, isMobile, user }) => {
  test.skip(isMobile, 'It needs a mouse: a phone has the dates among the filters.');
  await page.goto('/map');
  await shows(page, 'Map', 39);
  await listBesideMap(page);
  const end = page.locator('.cursor-ew-resize').last();
  const box = (await end.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - 500, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page).toHaveURL(/\/map\?period=\d{4}-\d\d-\d\d_\d{4}-\d\d-\d\d$/);
  const [first, last] = new URL(page.url()).searchParams.get('period')!.split('_').map((day) => Date.parse(day) / 1000);
  expect(first).toBe(Math.floor(Date.now() / 1000 / DAY) * DAY);
  // Until the end of its last day, as with the dates.
  const within = await prisma.concert.count({ where: { ...ofTheirArtists(user), dateStart: { gte: first, lt: last + DAY } } });
  expect(within).toBeLessThan(39);
  await shows(page, 'Map', within);
});

test('the timeline ends where the mouse is released (#199)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'It needs a mouse: a phone has the dates among the filters.');
  const end = page.locator('.cursor-ew-resize').last();
  /** Drags the end of the period to `x`. */
  const drag = async (move: (x: number, y: number) => Promise<unknown>) => {
    await page.goto('/map');
    await shows(page, 'Map', 39);
    await listBesideMap(page);
    const box = (await end.boundingBox())!;
    await end.hover();
    await page.mouse.down();
    await move(box.x - 500, box.y);
    await expect(page).toHaveURL(/period=/);
    return page.url();
  };
  const slowly = await drag(async (x, y) => {
    await page.mouse.move(x, y, { steps: 5 });
    await expect(page.locator('.pointer-events-none', { hasText: /^\w{3} \d+, \d{4}$/ })).toBeVisible(); // the day, beside the mouse
    await page.mouse.up();
  });
  // Released right after its last movement, before the page has drawn that one.
  const fast = await drag((x, y) =>
    page.evaluate(([clientX, clientY]) => {
      for (const type of ['mousemove', 'mouseup']) window.dispatchEvent(new MouseEvent(type, { clientX, clientY }));
    }, [x, y])
  );
  expect(fast).toBe(slowly);
});

test('the filters of the calendar and the map fit the screen and can be read', async ({ page, isMobile }) => {
  for (const path of ['/calendar', '/map']) {
    await page.goto(`${path}?cc=tr,at&lens=near&wknd=1&q=a`);
    if (isMobile) await filtersButton(page).click();
    await expect(country(page, 'Turkey')).toBeVisible();
    // Once the concerts are there: until then the countries are only those of the link.
    await expect(country(page, 'Germany')).toBeVisible();
    await noSeriousProblems(page);
    expect(await sideways(page)).toBe(0);
    if (isMobile) continue;
    // Below the fold, where axe can't judge its colours.
    await page.getByRole('button', { name: /^Clear (All )?Filters$/ }).scrollIntoViewIfNeeded();
    await noSeriousProblems(page);
  }
});

test.describe('signed out', () => {
  test.use({ signedIn: false });

  test('a shared link opens the map with its filters after sign-in, and they hold', async ({ page, user }) => {
    await page.goto('/map?cc=tr&period=90');
    await page.getByLabel('Username').fill(user.username);
    await page.getByLabel('Password').fill(user.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL('/map?cc=tr&period=90');
    await go(page, 'Calendar');
    await shows(page, 'Calendar', 3);
  });
});
