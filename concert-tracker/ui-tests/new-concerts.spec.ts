/** The message about new concerts (#9): the conditions in the settings, and the list it opens. */
import type { Page } from '@playwright/test';
import { concertId, expect, opener, panel, prisma, row, test } from './fixtures';

const now = () => Math.floor(Date.now() / 1000);

/** What the user's conditions are on the server. */
const stored = async (user: { id: number }) =>
  JSON.parse((await prisma.userSetting.findUnique({ where: { userId_key: { userId: user.id, key: 'NEWS_RULES' } } }))?.value ?? 'null');
const others = (page: Page, name: string) => page.getByRole('group', { name: 'Other artists you follow' }).getByRole('radio', { name });
/** "Of the 39 concerts on your list now, 12 fit." */
async function fit(page: Page) {
  const text = await page.getByText(/^Of the \d+ concerts on your list now, \d+ fits?\.$/).innerText();
  const [total, fits] = text.match(/\d+/g)!.map(Number);
  return { total, fits };
}

test('the conditions are saved as they are chosen, and say how much is left', async ({ page, user }) => {
  await prisma.userArtist.updateMany({ where: { userId: user.id, artist: { name: 'Vow of Salt' } }, data: { favorite: true } });
  await page.goto('/notifications');
  await page.getByRole('link', { name: 'Choose which concerts you hear about' }).click();
  await expect(others(page, 'All of them')).toBeChecked();
  const { total, fits } = await fit(page);
  expect(fits, 'by default everything on the list').toBe(total);

  await others(page, 'None').check();
  await expect.poll(async () => (await fit(page)).fits, 'only the favorite').toBeLessThan(total);
  const favorites = (await fit(page)).fits;
  expect(favorites).toBeGreaterThan(0);

  await others(page, 'Only some').check();
  await expect(page.getByText('No country and no distance is chosen')).toBeVisible();
  const countries = page.getByRole('group', { name: 'In these countries' });
  await countries.getByRole('checkbox', { name: 'Turkey' }).check();
  await expect.poll(async () => (await fit(page)).fits, 'and those in Turkey').toBeGreaterThan(favorites);
  const turkey = (await fit(page)).fits;
  await expect(page.getByText('No country and no distance is chosen')).toBeHidden();
  const near = page.getByRole('group', { name: 'Close to home' });
  await near.getByRole('checkbox', { name: 'Not further from Lisbon, Portugal than' }).check();
  await near.getByRole('combobox').selectOption({ label: '3,000 km' });
  await expect.poll(async () => (await fit(page)).fits, 'and the close ones').toBeGreaterThan(turkey);
  await expect.poll(() => stored(user)).toEqual({ bell: true, telegram: false, others: 'some', countries: ['tr'], km: 3000 });

  await page.reload();
  await expect(countries.getByRole('checkbox', { name: 'Turkey' })).toBeChecked();
  await expect(near.getByRole('combobox')).toHaveValue('3000');
  await page.getByRole('checkbox', { name: 'Tell me in the app' }).uncheck();
  await expect(page.getByRole('heading', { name: 'What I hear about' })).toBeHidden();
  await expect.poll(async () => (await stored(user)).bell).toBe(false);
});

test('a choice that could not be saved is taken back', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  await page.route('**/api/settings/news', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, body: '{}' }) : route.continue()));
  await page.goto('/settings?tab=notifications');
  await others(page, 'None').click();
  await expect(page.getByRole('alert').filter({ hasText: "Couldn't save" })).toBeVisible();
  await expect(others(page, 'All of them')).toBeChecked();
  expect(await stored(user)).toBeNull();
});

test('without a home city or a favorite the settings lead there', async ({ page, user }) => {
  await prisma.userSetting.deleteMany({ where: { userId: user.id, key: 'HOME_CITY' } });
  await page.goto('/settings?tab=notifications');
  await others(page, 'None').check();
  await expect(page.getByText('You have no favorites yet, so there will be no messages.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'You have none yet: choose them' })).toHaveAttribute('href', '/artists?show=favorites');
  await others(page, 'Only some').check();
  await page.getByRole('button', { name: 'Set your home city' }).click();
  await expect(page.getByLabel('City name')).toBeVisible();
});

test('the message opens exactly its concerts, apart from the filters and the visit', async ({ page, user }) => {
  const ids = [await concertId('Saint Voltage', 'Lyon'), await concertId('Hollow Kin', 'Tbilisi'), await concertId('Glass Cathedral', 'İstanbul')];
  const { id } = await prisma.notification.create({
    data: { userId: user.id, type: 'NEW_CONCERTS', message: '3 new concerts: Glass Cathedral, Saint Voltage and Hollow Kin.', concertIds: JSON.stringify(ids), createdAt: now() },
  });
  // A filter that would hide two of the three
  const visit = page.waitForResponse((r) => r.url().endsWith('/api/visits'));
  await page.goto('/?cc=tr');
  await visit;
  const rows = page.getByRole('article');
  await expect(rows).toHaveCount(3);
  const reported: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && r.url().includes('/api/visits') && reported.push(r.url()));

  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await page.getByRole('button', { name: /^3 new concerts: Glass/ }).click();
  await expect(page).toHaveURL(`/?news=${id}`);
  await expect(page.getByText(/^3 new concerts from your notification of/)).toBeVisible();
  await expect(rows).toHaveCount(3);
  for (const [artist, city] of [['Saint Voltage', 'Lyon'], ['Hollow Kin', 'Tbilisi'], ['Glass Cathedral', 'İstanbul']]) await expect(row(page, artist, city)).toBeVisible();
  await expect(page.locator('[data-lens]')).toHaveCount(0);

  // The filters work inside it, and the panel still knows the rest of the tour.
  await page.getByLabel('Search').fill('glass');
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(`/?news=${id}&q=glass`);
  await opener(row(page, 'Glass Cathedral', 'İstanbul')).click();
  await expect(panel(page).getByRole('region', { name: 'All 6 dates of this tour' }).getByRole('button')).toHaveCount(6);
  await page.getByRole('button', { name: 'Close details' }).click();
  await expect(page).toHaveURL(`/?news=${id}&q=glass`);
  expect(reported, 'the rest of the list was not seen').toEqual([]);

  // The whole list, with the filter it had before.
  await page.getByRole('link', { name: 'Show all concerts' }).click();
  await expect(page).toHaveURL('/?cc=tr');
  await expect(page.locator('[data-lens=new]')).toBeVisible();
  await expect(rows).toHaveCount(3);
  await expect(row(page, 'Saint Voltage', 'Lyon')).toHaveCount(0);
});

test('past concerts are no part of a message', async ({ page, user, isMobile }) => {
  const ids = [await concertId('Saint Voltage', 'Lyon'), await concertId('Hollow Kin', 'Tbilisi')];
  const { id } = await prisma.notification.create({ data: { userId: user.id, type: 'NEW_CONCERTS', message: '2 new concerts.', concertIds: JSON.stringify(ids), createdAt: now() } });
  const show = page.getByRole('group', { name: 'Show' });
  const openFilters = async () => {
    if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click();
  };
  await page.goto(`/?news=${id}`);
  await openFilters();
  await expect(show.getByRole('button', { name: 'Fri–Sun only' })).toBeVisible();
  await expect(show.getByRole('button', { name: 'Past concerts' })).toHaveCount(0);
  await page.goto('/');
  await openFilters();
  await expect(show.getByRole('button', { name: 'Past concerts' })).toBeVisible();
});

test('a message whose concerts have left the list says so', async ({ page, user }) => {
  const left = await concertId('Saint Voltage', 'Lyon');
  const stays = await concertId('Hollow Kin', 'Tbilisi');
  const make = (concertIds: number[]) => prisma.notification.create({
    data: { userId: user.id, type: 'NEW_CONCERTS', message: `${concertIds.length} new concerts.`, concertIds: JSON.stringify(concertIds), createdAt: now() },
  });
  await prisma.userArtist.deleteMany({ where: { userId: user.id, artist: { name: 'Saint Voltage' } } });
  await page.goto(`/?news=${(await make([left, stays])).id}`);
  await expect(page.getByText(/^1 of the 2 new concerts from your notification of .* is still on your list$/)).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(1);

  const gone = await make([left, await concertId('Saint Voltage', 'Toulouse')]);
  await page.goto(`/?news=${gone.id}`);
  await expect(page.getByText(/^0 of the 2 new concerts from your notification of .* are still on your list$/)).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
  await expect(page.getByText('No upcoming concerts match')).toHaveCount(0);

  // Somebody else's message is no message: the usual page.
  const mira = await prisma.user.findUniqueOrThrow({ where: { username: 'mira' } });
  const theirs = await prisma.notification.create({
    data: { userId: mira.id, type: 'NEW_CONCERTS', message: 'Two.', concertIds: JSON.stringify([left, stays]), createdAt: now() },
  });
  await page.goto(`/?news=${theirs.id}&cc=tr`);
  await expect(page.locator('[data-lens=new]')).toBeVisible();
  await expect(page).toHaveURL('/?cc=tr');
  await expect(page.getByText(/from your notification/)).toHaveCount(0);
});
