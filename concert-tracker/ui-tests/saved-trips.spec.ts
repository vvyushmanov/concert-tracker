/** Saved trips (#217): saving a plan, changing it, from two devices too, and deleting it. */
import type { Page } from '@playwright/test';
import { retryWrite } from '../lib/retryWrite';
import { dayText, daysText } from '../lib/trips/view';
import { endSession, expect, noSeriousProblems, panel, prisma, sideways, test, type Account } from './fixtures';
import { on, shows, span } from './trip-shows';

const has = (page: Page, name: string) => page.getByRole('button', { name: `Take out ${name}` });
const said = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Close' }) });
const title = (page: Page) => page.getByRole('heading', { level: 1 });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
};
const saved = (page: Page, method = 'PATCH') => page.waitForResponse((r) => r.request().method() === method && /\/api\/trips\/\d+$/.test(r.url()) && r.ok());
/** A trip of 8 nights with these concerts, all of them known to the user already → its id. */
async function trip(user: Account, concerts: { id: number }[], name = 'Spring') {
  const stamps = { createdAt: 0, updatedAt: 0 };
  await prisma.userConcert.createMany({ data: concerts.map((c) => ({ userId: user.id, concertId: c.id, status: 'INTERESTED' as const, ...stamps })) });
  const { id } = await prisma.trip.create({ data: { userId: user.id, name, dayOut: on(0), dayBack: on(8), ...stamps, concerts: { create: concerts.map((c, i) => ({ concertId: c.id, must: i === 0 })) } } });
  return id;
}
/** The same user on another device. */
async function otherDevice(page: Page) {
  const context = await page.context().browser()!.newContext({ storageState: await page.context().storageState(), baseURL: new URL(page.url()).origin });
  await context.route(/tile\.openstreetmap\.org/, (route) => route.abort());
  return context.newPage();
}

test('a plan is saved, listed, and linked from its concerts', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Berlin', day: 7 } });
  await prisma.userConcert.create({ data: { userId: user.id, concertId: Birch.id, status: 'GOING', createdAt: 0, updatedAt: 0 } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const total = await page.getByRole('region', { name: 'What it costs' }).locator('dd').last().innerText();
  await expect(page.getByText(`${total} + 3 tickets · 3 concerts`)).toHaveCount(2); // on its version, and next to the button
  await page.getByRole('button', { name: 'Save trip' }).click();

  await expect(page).toHaveURL(/\/trips\/\d+$/);
  await expect(title(page)).toHaveText('Wien, Praha and Berlin');
  await expect(said(page)).toContainText('Saved to your trips. 2 concerts marked Interested');
  await expect(page.getByText(daysText({ out: on(0), back: on(8) }, true), { exact: true })).toBeVisible();
  for (const { name } of [Alder, Birch, Cedar]) await expect(has(page, name)).toBeVisible();
  await fine(page);
  const url = new URL(page.url()).pathname;
  await page.reload();
  await expect(title(page)).toHaveText('Wien, Praha and Berlin');
  await expect(said(page)).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Trips' }).click();
  await expect(title(page)).toHaveText('Trips');
  const item = page.getByRole('list', { name: 'Trips to come' }).getByRole('listitem');
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('Wien → Praha → Berlin');
  await expect(item).toContainText(`${Alder.name}, ${Birch.name} and ${Cedar.name}`);
  await expect(item).toContainText(`${total} + 3 tickets · 3 concerts`);
  await expect(item.getByRole('img', { name: `concerts on ${dayText(on(4))}, ${dayText(on(6))} and ${dayText(on(7))}` })).toBeVisible();

  await page.goto(`/?concert=${Alder.id}`);
  await expect(panel(page).getByText(`In your trip Wien, Praha and Berlin, ${span(0, 8)}`)).toBeVisible();
  await page.goto(`/concerts/${Cedar.id}`);
  await page.getByRole('link', { name: 'Wien, Praha and Berlin' }).click();
  await expect(page).toHaveURL(url);
});

test('two spellings are one city, and a ticket in euros counts whatever the other shops take', async ({ page, user }) => {
  const { id: _, ...wien } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: 'Wien' } });
  const vienna = `${user.username} Vienna`;
  await prisma.cityMapping.create({ data: { ...wien, originalCity: vienna } });
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4, ticket: ['900 CZK', '950 CZK', '36 EUR'] }, Birch: { city: vienna, day: 6, ticket: '20 EUR' } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const week = page.getByRole('group', { name: 'How long' }).getByRole('button', { name: /^One week/ });
  await expect(week).toContainText('2 concerts · Wien');
  await expect(week).not.toContainText(vienna);
  const costs = page.getByRole('region', { name: 'What it costs' });
  await expect(costs.getByText('~€56', { exact: true })).toBeVisible();
  await expect(costs.getByText('Not in the sum')).toHaveCount(0);

  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(title(page)).toHaveText(/^Wien in [A-Z][a-z]+$/);
  await page.goto('/trips');
  const item = page.getByRole('list', { name: 'Trips to come' }).getByRole('listitem');
  await expect(item).toContainText('Wien');
  await expect(item).not.toContainText(vienna);
});

test('changes, the name and the notes are there on another device', async ({ page, user, allowErrors }) => {
  allowErrors(/409/); // the change that is refused
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Praha', day: 7 } });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  let done = saved(page);
  await page.getByRole('button', { name: `Add ${Cedar.name}, Praha` }).click();
  await expect(said(page)).toContainText(`${Cedar.name} added, and marked Interested`);
  await done;
  done = saved(page);
  await page.getByRole('button', { name: 'Return a day later' }).click();
  await done;

  await page.getByRole('button', { name: 'Rename the trip' }).click();
  const name = page.getByRole('textbox', { name: 'Name of the trip' });
  await name.fill('Never mind');
  await name.press('Escape');
  await expect(title(page)).toHaveText('Spring');
  await page.getByRole('button', { name: 'Rename the trip' }).click();
  await name.fill('  Three nights of noise ');
  await fine(page);
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(title(page)).toHaveText('Three nights of noise');
  await page.getByRole('textbox', { name: 'Notes' }).fill('Hotel by the station\nMeet Mira');
  await page.getByRole('button', { name: 'Save notes' }).click();
  await expect(page.getByText('Notes saved')).toBeVisible();

  const other = await otherDevice(page);
  await other.goto(`/trips/${id}`);
  await expect(title(other)).toHaveText('Three nights of noise');
  await expect(other.getByRole('textbox', { name: 'Notes' })).toHaveValue('Hotel by the station\nMeet Mira');
  await expect(other.getByRole('group', { name: 'Return' })).toContainText(dayText(on(9)));
  for (const c of [Alder, Birch, Cedar]) await expect(has(other, c.name)).toBeVisible();

  // Changed there while it is open here: what was made from the old plan isn't written over it
  done = saved(other);
  await has(other, Birch.name).click();
  await done;
  await has(page, Alder.name).click();
  await expect(said(page)).toContainText('The trip was changed on another device meanwhile. This is how it is now.');
  await expect(has(page, Alder.name)).toBeVisible();
  await expect(has(page, Birch.name)).toBeHidden();
  done = saved(page);
  await has(page, Alder.name).click();
  await done;
  await said(page).getByRole('button', { name: 'Undo' }).click();
  await expect(has(page, Alder.name)).toBeVisible();
  await expect.poll(() => prisma.tripConcert.count({ where: { tripId: id } })).toBe(2);
  await other.context().close();
});

test('a change that didn’t arrive is said, and sent again', async ({ page, user, allowErrors }) => {
  allowErrors(/ERR_FAILED|ERR_INTERNET_DISCONNECTED/);
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  await page.route('**/api/trips/*', (route) => route.abort());
  await has(page, Birch.name).click();
  const status = page.getByRole('status').filter({ hasText: 'The last change is not saved.' });
  await expect(status).toBeVisible();
  await page.unroute('**/api/trips/*');
  const done = saved(page);
  await status.getByRole('button', { name: 'Try again' }).click();
  await done;
  await expect(status).toBeHidden();
  await page.reload();
  await expect(has(page, Alder.name)).toBeVisible();
  await expect(has(page, Birch.name)).toBeHidden();
});

test('come back to the tab: what another device changed is there, also a name that is the old one again', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  await page.getByRole('button', { name: 'Rename the trip' }).click();
  await page.getByRole('textbox', { name: 'Name of the trip' }).fill('Tour');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(title(page)).toHaveText('Tour');
  await page.waitForLoadState('networkidle'); // the page has its new name from the server
  const back = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  // As the app writes: tests side by side meet in these tables
  await retryWrite(() => prisma.trip.update({ where: { id }, data: { name: 'Spring', version: { increment: 1 }, dayBack: on(9), concerts: { deleteMany: { concertId: Birch.id } } } }));
  await back();
  await expect(title(page)).toHaveText('Spring');
  await expect(has(page, Birch.name)).toBeHidden();
  await expect(page.getByRole('group', { name: 'Return' })).toContainText(dayText(on(9)));
  await expect(has(page, Alder.name)).toBeVisible();
});

test('signed out meanwhile: nothing is said to be saved', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 401/);
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible(); // the page runs: only then does it take what is typed
  const cookies = await page.context().cookies();
  await endSession(page);
  await page.getByRole('textbox', { name: 'Notes' }).fill('Hotel by the station');
  await page.getByRole('button', { name: 'Save notes' }).click();
  await expect(page.getByText('Not saved. Try again in a moment.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Notes' })).toHaveValue('Hotel by the station');
  await has(page, Birch.name).click();
  const status = page.getByRole('status').filter({ hasText: 'The last change is not saved.' });
  await expect(status).toBeVisible();

  await page.context().addCookies(cookies);
  let done = saved(page);
  await status.getByRole('button', { name: 'Try again' }).click();
  await done;
  await expect(status).toBeHidden();
  done = saved(page);
  await page.getByRole('button', { name: 'Save notes' }).click();
  await done;
  await expect(page.getByText('Notes saved')).toBeVisible();
  expect(await prisma.trip.findUnique({ where: { id }, select: { notes: true, concerts: { select: { concertId: true } } } })).toEqual({ notes: 'Hotel by the station', concerts: [{ concertId: Alder.id }] });
});

test('an answer that got lost: the next change is no conflict', async ({ page, user, allowErrors }) => {
  allowErrors(/ERR_FAILED/);
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  await page.route('**/api/trips/*', async (route) => {
    await route.fetch(); // it arrives
    await route.abort();
  });
  await has(page, Birch.name).click();
  await expect(page.getByText('The last change is not saved.')).toBeVisible();
  await page.unroute('**/api/trips/*');
  await page.getByRole('button', { name: 'Return a day later' }).click();
  await expect.poll(async () => (await prisma.trip.findUniqueOrThrow({ where: { id } })).dayBack).toBe(on(9));
  await expect(page.getByRole('group', { name: 'Return' })).toContainText(dayText(on(9)));
  await expect(page.getByText('changed on another device')).toHaveCount(0);
  expect(await prisma.tripConcert.count({ where: { tripId: id } })).toBe(1);
});

test('other versions, and Back to a list that is up to date', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  await trip(user, [Alder, Birch]);
  await page.goto('/trips');
  await page.getByRole('link', { name: 'Spring' }).click();
  await expect(title(page)).toHaveText('Spring');
  const versions = page.getByRole('group', { name: 'How long' });
  await expect(versions).toHaveCount(0);
  await page.getByText('Shorter or longer').click();
  await expect(versions.getByRole('button', { name: /^One week/ })).toHaveAttribute('aria-pressed', 'true');
  await fine(page);
  const done = saved(page);
  await versions.getByRole('button', { name: /^Short/ }).click();
  await done;
  await expect(has(page, Birch.name)).toBeHidden();
  // No must, no versions around it
  await page.getByRole('button', { name: `Must see ${Alder.name}` }).click();
  await expect(page.getByText('on a concert you must see: then there are other versions')).toBeVisible();

  await page.goBack();
  const item = page.getByRole('list', { name: 'Trips to come' }).getByRole('listitem');
  await expect(item).toContainText('· 1 concert');
  await expect(item).toContainText(daysText({ out: on(3), back: on(5) }, true));
});

test('deleted, and back again; the marks stay', async ({ page, user, allowErrors }) => {
  allowErrors(/404/); // opened after it was deleted
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await trip(user, [Alder]);
  await page.goto(`/trips/${id}`);
  await page.getByRole('button', { name: 'Delete trip' }).click();
  await expect(page).toHaveURL(/\/trips$/);
  await expect(said(page)).toContainText('“Spring” deleted');
  await expect(page.getByText('Nothing is saved yet.')).toBeVisible();
  await said(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('link', { name: 'Spring' })).toBeVisible();
  await expect(said(page)).toHaveCount(0);

  await page.getByRole('link', { name: 'Spring' }).click();
  await page.getByRole('button', { name: 'Delete trip' }).click();
  await expect(said(page)).toContainText('“Spring” deleted');
  await page.goto(`/trips/${id}`);
  await expect(title(page)).toHaveText('No such trip');
  await page.goto(`/?concert=${Alder.id}`);
  await expect(panel(page).getByRole('button', { name: /^Interested: / })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel(page).getByText('In your trip')).toHaveCount(0);
});

test('a trip that is over is under Past trips', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await trip(user, [Alder]);
  await prisma.trip.create({ data: { userId: user.id, name: 'Last year', dayOut: on(-400), dayBack: on(-396), createdAt: 0, updatedAt: 0 } });
  await page.goto('/trips');
  await expect(page.getByRole('list', { name: 'Trips to come' }).getByRole('link')).toHaveText(['Spring']);
  const past = page.getByRole('list', { name: 'Past trips' }).getByRole('link');
  await expect(past).toHaveText(['Last year']);
  await past.click();
  await expect(title(page)).toHaveText('Last year');
  await fine(page);
});

test('nobody else can open a trip', async ({ page, user, allowErrors }) => {
  allowErrors(/404/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const { id: stranger } = await prisma.user.create({ data: { username: `${user.username} other`, hashedPassword: '', createdAt: 0, updatedAt: 0 } });
  const { id } = await prisma.trip.create({ data: { userId: stranger, name: 'Theirs', dayOut: on(0), dayBack: on(8), createdAt: 0, updatedAt: 0, concerts: { create: { concertId: Alder.id, must: true } } } });
  await page.goto(`/trips/${id}`);
  await expect(title(page)).toHaveText('No such trip');
  await fine(page);
  expect((await page.request.patch(`/api/trips/${id}`, { data: { name: 'Mine' } })).status()).toBe(404);
  expect((await page.request.delete(`/api/trips/${id}`)).status()).toBe(404);
  await page.getByRole('link', { name: 'My trips' }).click();
  await expect(page.getByText('Nothing is saved yet.')).toBeVisible();
});

test('a concert that was put off stays until it is taken out, and a cancelled one is said', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Berlin', day: 7 } });
  const id = await trip(user, [Birch, Alder, Cedar]); // Birch is a must
  const { cityMappingId: graz } = await prisma.concert.findFirstOrThrow({ where: { cityMapping: { originalCity: 'Graz' } } }); // nobody knows yet where that is
  await prisma.concert.update({ where: { id: Cedar.id }, data: { cityMappingId: graz } });
  await prisma.concert.update({ where: { id: Alder.id }, data: { delistedAt: Math.floor(Date.now() / 1000) } });
  await prisma.concert.update({ where: { id: Birch.id }, data: { dateStart: on(34), dateEnd: on(34) } });
  await page.goto('/trips');
  await expect(page.getByText(`${Alder.name} is no longer listed, it may be cancelled`)).toBeVisible();
  await expect(page.getByText(`${Birch.name} is on ${dayText(on(34))} now and no longer fits`)).toBeVisible();
  const nowhere = page.getByText(`${Cedar.name} is in Graz now, and we don’t know yet where that is`);
  await expect(nowhere).toBeVisible();
  await page.getByRole('link', { name: 'Spring' }).click();
  await expect(page.getByText('No longer listed, it may be cancelled', { exact: true })).toBeVisible();
  const moved = page.getByText(`${Birch.name} is on ${dayText(on(34))} now and no longer fits this trip.`);
  let done = saved(page);
  await page.getByRole('button', { name: 'Leave a day later' }).click();
  await done;
  await expect(moved).toBeVisible();
  await expect(nowhere).toBeVisible();
  // Another change loses neither of them, nor the must
  const stored = () => prisma.tripConcert.findMany({ where: { tripId: id }, select: { concertId: true, must: true }, orderBy: { concertId: 'asc' } });
  expect(await stored()).toEqual([Alder, Birch, Cedar].map((c) => ({ concertId: c.id, must: c === Birch })).sort((a, b) => a.concertId - b.concertId));
  await expect(page.getByRole('link', { name: 'Plan around it' })).toHaveAttribute('href', `/trips/plan?must=${Birch.id}`);
  await fine(page);
  done = saved(page);
  await page.getByRole('button', { name: 'Take it out' }).first().click();
  await done;
  await expect(moved).toBeHidden();
  // At once, not when the server has answered: a second press must not follow
  let answer = () => {};
  const held = new Promise<void>((go) => (answer = go));
  await page.route('**/api/trips/*', async (route) => {
    await held;
    await route.continue();
  });
  done = saved(page);
  await page.getByRole('button', { name: 'Take it out' }).click();
  await expect(nowhere).toBeHidden();
  answer();
  await done;
  expect(await stored()).toEqual([{ concertId: Alder.id, must: false }]);
});

test('a must that was put off to another evening of the trip comes back as a must', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  const id = await trip(user, [Birch, Alder]); // Birch is a must
  await prisma.concert.update({ where: { id: Birch.id }, data: { dateStart: on(4), dateEnd: on(4) } });
  await page.goto(`/trips/${id}`);
  await expect(has(page, Alder.name)).toBeVisible(); // the evening is still Alder's
  const done = saved(page);
  await page.getByRole('button', { name: `Swap in ${Birch.name}, Praha` }).click();
  await done;
  await expect(has(page, Alder.name)).toBeHidden();
  await expect(page.getByRole('button', { name: `Must see ${Birch.name}` })).toHaveAttribute('aria-pressed', 'true');
});

test('long notes are saved whole', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await trip(user, [Alder]);
  await page.goto(`/trips/${id}`);
  const long = 'a "b" '.repeat(10_000).trim(); // more than 64 KiB on its way: a request that outlives its page can't be so long
  await page.getByRole('textbox', { name: 'Notes' }).fill(long);
  await page.getByRole('button', { name: 'Save notes' }).click();
  await expect(page.getByText('Notes saved')).toBeVisible();
  expect((await prisma.trip.findUniqueOrThrow({ where: { id } })).notes === long).toBe(true);
});

test('without a home city a saved trip says what is missing', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await trip(user, [Alder]);
  await prisma.userSetting.deleteMany({ where: { userId: user.id, key: 'HOME_CITY' } });
  await page.goto('/trips');
  await expect(page.getByRole('list', { name: 'Trips to come' }).getByRole('listitem')).toContainText('1 concert');
  await expect(page.getByRole('list', { name: 'Past trips' })).toHaveCount(0);
  await page.goto(`/trips/${id}`);
  await expect(title(page)).toHaveText('Spring');
  await expect(page.getByRole('link', { name: 'Set your home city' })).toHaveAttribute('href', '/settings');
});

test('on a phone Trips is in the bottom bar, and Artists under More', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'the bottom bar');
  await page.goto('/');
  const tabs = page.getByRole('navigation', { name: 'Main' }).getByRole('link');
  await expect(tabs.filter({ visible: true })).toHaveText(['Concerts', 'Calendar', 'Map', 'Trips']);
  await tabs.filter({ hasText: 'Trips' }).click();
  await expect(title(page)).toHaveText('Trips');
  await expect(tabs.filter({ hasText: 'Trips' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('navigation', { name: 'More pages' }).getByRole('link', { name: 'Artists' }).click();
  await expect(page).toHaveURL(/\/artists$/);
});

test.describe('an admin', () => {
  test.use({ role: 'ADMIN' });
  test('the top bar holds everything from 1024 px on', async ({ page, user, isMobile }) => {
    test.skip(isMobile, 'the top bar');
    const asking = await prisma.user.create({ data: { username: `${user.username} asks`, hashedPassword: '', createdAt: 0, updatedAt: 0 } });
    await prisma.friendship.create({ data: { userId: asking.id, friendId: user.id, status: 'PENDING', createdAt: 0, updatedAt: 0 } });
    await page.goto('/trips');
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /friend requests?/ })).toBeVisible();
    await expect(page.getByRole('banner').getByRole('button', { name: 'Admin' })).toBeVisible();
    for (const width of [1024, 1279, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const ends = await page.getByRole('banner').locator('a, button').filter({ visible: true }).evaluateAll((all) => all.map((e) => ({ what: e.textContent, x: e.getBoundingClientRect().x, end: e.getBoundingClientRect().right })));
      expect(ends.length).toBe(11);
      expect(ends.filter((e, i) => e.end > width - 16 || (i > 0 && e.x < ends[i - 1].end)), `outside or on top of each other at ${width} px`).toEqual([]);
    }
  });
});

test('a trip that couldn’t be deleted is still there, and says so', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await trip(user, [Alder]);
  await page.goto(`/trips/${id}`);
  await page.route('**/api/trips/*', (route) => route.fulfill({ status: 500, json: {} }), { times: 1 });
  await page.getByRole('button', { name: 'Delete trip' }).click();
  await expect(page.getByText('The trip is not deleted. Try again in a moment.')).toBeVisible();
  await expect(page).toHaveURL(`/trips/${id}`);
  await page.getByRole('button', { name: 'Delete trip' }).click();
  await expect(page).toHaveURL(/\/trips$/);
});
