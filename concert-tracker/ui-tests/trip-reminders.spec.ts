/** Reminders of a saved trip and the price of its flights (#220). The messages themselves: tests/trip-reminders.test.ts, tests/trip-fares.test.ts. */
import type { Page } from '@playwright/test';
import { serverToday } from '../lib/concertDates';
import { getHome } from '../lib/homeCity';
import { storedKey } from '../lib/trips/fareRows';
import type { Plan } from '../lib/trips/rules';
import { dayText } from '../lib/trips/view';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';
import { DAY, on, shows, span } from './trip-shows';

const today = serverToday();
const card = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
};
const saved = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/trips\/\d+$/.test(r.url()) && r.ok());

/** Ten days ago the user saved these concerts, 8 nights. The others came since. */
async function trip(user: Account, concerts: { id: number }[]) {
  const stamps = { createdAt: today - 10 * DAY, updatedAt: today - 10 * DAY };
  await prisma.userConcert.createMany({ data: concerts.map((c) => ({ userId: user.id, concertId: c.id, status: 'INTERESTED' as const, ...stamps })) });
  return (await prisma.trip.create({ data: {
    userId: user.id, name: 'Spring', dayOut: on(0), dayBack: on(8), newSince: today - 10 * DAY, ...stamps,
    concerts: { create: concerts.map((c, i) => ({ concertId: c.id, must: i === 0 })) },
  } })).id;
}

// Somebody looks the flights up. The job is off here, so nobody is asked. No other test looks at this key.
test.beforeAll(async () => {
  const [key, stamps] = ['TRAVELPAYOUTS_TOKEN', { createdAt: 0, updatedAt: 0 }];
  await prisma.setting.upsert({ where: { key }, update: { value: 'made-up' }, create: { key, value: 'made-up', valueType: 'string', ...stamps } });
});

test('concerts that came since: into the trip, or not for this trip', async ({ page, user }) => {
  const { Alder, Birch, Cedar, Dogwood } = await shows(user, {
    Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 7 }, Cedar: { city: 'Wien', day: 5 }, Dogwood: { city: 'Wien', day: 6 },
  });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  const fresh = card(page, 'New since you saved it');
  await expect(fresh.getByRole('listitem')).toHaveCount(2);
  await expect(fresh.getByRole('listitem').filter({ hasText: Cedar.name })).toContainText('Fits into the trip, nothing more to travel');
  await fine(page);

  let done = saved(page);
  await fresh.getByRole('button', { name: `Not for this trip: ${Dogwood.name}` }).click();
  await done;
  await expect(page.getByText(`${Dogwood.name} is not for this trip. It stays among the other concerts of its day.`)).toBeVisible();
  await expect(fresh.getByRole('listitem')).toHaveCount(1);
  done = saved(page);
  await fresh.getByRole('button', { name: `Add the new ${Cedar.name}` }).click();
  await done;
  await expect(page.getByRole('button', { name: `Take out ${Cedar.name}` })).toBeVisible();
  await expect(fresh).toBeHidden();

  await page.reload();
  await expect(page.getByRole('button', { name: `Take out ${Cedar.name}` })).toBeVisible();
  await expect(fresh).toBeHidden();
  await expect(page.getByRole('button', { name: `Add ${Dogwood.name}, Wien` })).toBeVisible();
});

test('new ones that take the place of another, and more than three', async ({ page, user }) => {
  const { Alder, Birch, Cedar, Dogwood, Elder, Fir } = await shows(user, {
    Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 6 }, Cedar: { city: 'Wien', day: 6 }, Dogwood: { city: 'Wien', day: 2 }, Elder: { city: 'Wien', day: 3 }, Fir: { city: 'Wien', day: 5 },
  });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  const fresh = card(page, 'New since you saved it');
  await expect(fresh.getByRole('listitem')).toHaveCount(3);
  await fresh.getByRole('button', { name: '1 more new concert' }).click();
  await expect(fresh.getByRole('listitem')).toHaveCount(4);
  for (const c of [Cedar, Dogwood, Elder, Fir]) await expect(fresh.getByRole('listitem').filter({ hasText: c.name })).toBeVisible();
  await expect(fresh.getByRole('listitem').filter({ hasText: Cedar.name })).toContainText(`Instead of ${Birch.name}`);
  await fine(page);

  const done = saved(page);
  await fresh.getByRole('button', { name: `Swap in the new ${Cedar.name}` }).click();
  await done;
  await expect(page.getByRole('button', { name: `Take out ${Cedar.name}` })).toBeVisible();
  await expect(page.getByRole('button', { name: `Take out ${Birch.name}` })).toBeHidden();
});

test('a plan that isn’t saved is still said, whatever else is pressed', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 6 }, Cedar: { city: 'Wien', day: 5 } });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  const fails = '**/api/trips/*';
  await page.route(fails, (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: {} }) : route.continue()));
  await page.getByRole('button', { name: 'Return a day later' }).click();
  await expect(page.getByText('The last change is not saved.')).toBeVisible();
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await page.getByRole('button', { name: `Not for this trip: ${Cedar.name}` }).click();
  await answered;
  await expect(page.getByRole('button', { name: `Not for this trip: ${Cedar.name}` })).toBeVisible();
  await expect(page.getByText('The last change is not saved.')).toBeVisible();
  await page.unroute(fails);
  const done = saved(page);
  await page.getByRole('button', { name: 'Try again' }).click();
  await done;
  expect((await prisma.trip.findUniqueOrThrow({ where: { id } })).dayBack).toBe(on(9));
});

/** The price of its flights, some days ago, as the job stores it. */
async function fares(user: Account, id: number, concerts: { id: number }[], prices: [ago: number, euros: number][]) {
  const rows = await prisma.concert.findMany({ where: { id: { in: concerts.map((c) => c.id) } }, include: { cityMapping: true }, orderBy: { dateStart: 'asc' } });
  const plan = { out: on(0), back: on(8), picks: rows.map((c) => ({ city: { key: c.cityMapping!.cityNormalizedId }, day: c.dateStart, last: c.dateEnd })) } as unknown as Plan;
  const key = storedKey(plan, (await getHome(user.id)).departures)!;
  await prisma.tripFare.createMany({ data: prices.map(([ago, euros]) => ({ tripId: id, key, live: true, day: today - ago * DAY, euros, minutes: 420, route: 'LIS-VIE VIE-LIS' })) });
}

test('how the price of the flights went, and what it changes in the costs', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 6 } });
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  const price = card(page, 'Flight price');
  await expect(price).toContainText('Not looked up yet for these days.');

  await fares(user, id, [Alder, Birch], [[10, 230], [7, 251], [3, 240], [0, 187]]);
  await page.reload();
  await expect(price).toContainText('€187 now, €230 when you saved the trip');
  await expect(price).toContainText(`There and back, for exactly these days. On sale, looked up on ${dayText(today)}.`);
  await expect(price.getByRole('img', { name: 'From €230 to €187, between €187 and €251' })).toBeVisible();
  await expect(card(page, 'What it costs')).toContainText('€187');
  await expect(card(page, 'What it costs')).toContainText(`Flights cost what was on sale for these days on ${dayText(today)}.`);
  await fine(page);

  // The price was for those days
  const done = saved(page);
  await page.getByRole('button', { name: 'Return a day later' }).click();
  await expect(price).toContainText('Not looked up yet for these days.');
  await done;
});

test('there by a train that is chosen, back by a flight whose price is known', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Paris', day: 7 } });
  await prisma.userSetting.updateMany({ where: { userId: user.id, key: 'HOME_CITY' }, data: { value: JSON.stringify({ name: 'Bratislava, Slovakia', lat: 48.15, lon: 17.11 }) } });
  const id = await trip(user, [Alder, Birch]);
  const { cityMapping } = await prisma.concert.findUniqueOrThrow({ where: { id: Alder.id }, include: { cityMapping: true } });
  const leg = { start: 'home', end: cityMapping!.cityNormalizedId, day: on(0), leaves: '10:00', arrives: '11:06', nights: 0, minutes: 66, changes: 0, from: 'Bratislava hl.st.', to: 'Wien Hbf', lines: ['REX 2541'] };
  await prisma.trip.update({ where: { id }, data: { tickets: JSON.stringify([{ by: 'land', legs: [leg], euros: 11, name: null, link: null }]) } });
  await fares(user, id, [Alder, Birch], [[0, 140]]);
  await page.goto(`/trips/${id}`);
  const costs = card(page, 'What it costs');
  await expect(costs).toContainText(`The way there costs what you chose, the flight back what was on sale for these days on ${dayText(today)}.`);
  await expect(costs).toContainText('€151');
});

test('no price where nobody looks the flights up', async ({ page, user }) => {
  // There and back by train: neither of the two sources is asked
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prisma.userSetting.updateMany({ where: { userId: user.id, key: 'HOME_CITY' }, data: { value: JSON.stringify({ name: 'Bratislava, Slovakia', lat: 48.15, lon: 17.11 }) } });
  const id = await trip(user, [Alder]);
  await page.goto(`/trips/${id}`);
  await expect(card(page, 'Tell me when').getByRole('checkbox')).toHaveCount(3);
  await expect(card(page, 'Tell me when').getByRole('checkbox', { name: 'The flights get 15% cheaper' })).toHaveCount(0);
  await expect(card(page, 'Flight price')).toHaveCount(0);
});

test('a trip that can’t be made as planned: its price stays, but nobody looks for another', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 8 } }); // on the day of return
  const id = await trip(user, [Alder, Birch]);
  await page.goto(`/trips/${id}`);
  const cheaper = card(page, 'Tell me when').getByRole('checkbox', { name: 'The flights get 15% cheaper' });
  await expect(card(page, 'Tell me when').getByRole('checkbox')).toHaveCount(3);
  await expect(cheaper).toHaveCount(0);
  await expect(card(page, 'Flight price')).toHaveCount(0);
  await fares(user, id, [Alder, Birch], [[1, 210]]);
  await page.reload();
  await expect(card(page, 'Flight price')).toContainText('€210 now');
  await expect(cheaper).toHaveCount(0);
});

test('a reminder pressed twice quickly keeps the last press', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await trip(user, [Alder]);
  await page.goto(`/trips/${id}`);
  const tell = card(page, 'Tell me when');
  const visa = tell.getByRole('checkbox', { name: /apply for a visa/ });
  const near = tell.getByRole('checkbox', { name: /fits into the trip/ });
  await expect(near).toBeChecked();
  await prisma.trip.update({ where: { id }, data: { remindNear: false } }); // tells when the page is loaded again
  let release = () => {};
  const held = new Promise<void>((go) => (release = go));
  await page.route('**/api/trips/*', async (route) => {
    if (route.request().method() === 'PATCH' && route.request().postData()!.includes('true')) await held;
    await route.continue();
  });
  await visa.uncheck();
  await visa.check();
  await expect(near).not.toBeChecked();
  await expect(visa).toBeChecked();
  const done = saved(page);
  release();
  await done;
  await expect(visa).toBeChecked();
  expect((await prisma.trip.findUniqueOrThrow({ where: { id } })).remindVisa).toBe(true);

  // And when both fail, it is as the server has it
  await page.unroute('**/api/trips/*');
  let fail = () => {};
  const pressed = new Promise<void>((go) => (fail = go));
  await page.route('**/api/trips/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    await pressed; // no answer before both presses
    await route.fulfill({ status: 500, json: {} });
  });
  await visa.uncheck();
  await visa.check();
  fail();
  await expect(tell.getByRole('alert')).toBeVisible();
  await expect(visa).toBeChecked();
});

test('what to be told about is kept, and said when it is not', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await trip(user, [Alder]);
  await page.goto(`/trips/${id}`);
  const tell = card(page, 'Tell me when');
  const visa = tell.getByRole('checkbox', { name: /apply for a visa/ });
  const cheaper = tell.getByRole('checkbox', { name: 'The flights get 15% cheaper' });
  await expect(tell.getByRole('checkbox', { checked: true })).toHaveCount(4);
  let done = saved(page);
  await visa.uncheck();
  await done;
  done = saved(page);
  await cheaper.uncheck();
  await done;
  await page.reload();
  await expect(visa).not.toBeChecked();
  await expect(cheaper).not.toBeChecked();
  await expect(tell.getByRole('checkbox', { checked: true })).toHaveCount(2);

  // Switched on another device: there when the user comes back to the tab
  await prisma.trip.update({ where: { id }, data: { remindNear: false } });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(tell.getByRole('checkbox', { name: /fits into the trip/ })).not.toBeChecked();
  await expect(tell.getByRole('checkbox', { checked: true })).toHaveCount(1);

  await page.route('**/api/trips/*', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: {} }) : route.continue()));
  await visa.click();
  await expect(tell.getByRole('alert')).toHaveText('That is not saved. Try again in a moment.');
  await expect(visa).not.toBeChecked();
});

test('a reminder under the bell leads to the trip', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await trip(user, [Alder]);
  const say = (message: string, type: 'TRIP' | 'CONCERT_GONE', concertId?: number) => prisma.notification.create({ data: { userId: user.id, message, type, concertId, tripId: id, createdAt: Math.floor(Date.now() / 1000) } });
  await say('The flights for your trip “Spring” are 18% cheaper now: €187 instead of €230.', 'TRIP');
  await say(`No longer listed: ${Alder.name}, Wien. It is in your trip “Spring”.`, 'CONCERT_GONE', Alder.id);
  for (const [i, text] of ['18% cheaper now', 'It is in your trip “Spring”'].entries()) {
    await page.goto('/');
    await page.getByRole('button', { name: `Notifications, ${2 - i} unread` }).click();
    await page.getByText(text).click();
    await expect(page).toHaveURL(`/trips/${id}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Spring');
    await expect(page.getByText(span(0, 8)).first()).toBeVisible();
  }
  await page.goto('/notifications');
  await expect(page.getByText('18% cheaper now')).toBeVisible();
  await fine(page);
});
