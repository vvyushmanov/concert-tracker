/** When flying a few days earlier or later is cheaper, a trip says so (#392). The prices are made up here: nobody is asked. */
import type { Page } from '@playwright/test';
import { concertDayKey, serverToday } from '../lib/concertDates';
import type { FlightOffer, Journey } from '../lib/trips/tickets';
import { tripKey } from '../lib/flights/rules';
import { dayText } from '../lib/trips/view';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
import { DAY, on, savedWith, shows, span } from './trip-shows';

const cheaper = (page: Page) => page.getByRole('region', { name: 'Cheaper on other days' });
const said = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Close' }) });
const saved = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/trips\/\d+$/.test(r.url()) && r.ok());
/** €200 on each day, but for these: `{ 'LIS-VIE': { [-1]: 60, 0: null } }`, days after SAT; null: no flight. The list is of what was asked for. */
async function prices(page: Page, others: Record<string, Record<number, number | null>>) {
  const asked: string[] = [];
  await page.route('**/api/trips/flights/days?**', (route) => {
    const leg = new URL(route.request().url()).searchParams.get('leg')!;
    asked.push(leg);
    const days = Array.from({ length: 31 }, (_, i) => i - 11);
    return route.fulfill({ json: { first: on(-11), last: on(19), seenAt: serverToday() + DAY / 2, prices: Object.fromEntries(days.flatMap((n) => {
      const price = others[leg.slice(0, 7)]?.[n];
      return price === null ? [] : [[concertDayKey(on(n)), price ?? 200]];
    })) } });
  });
  return asked;
}

test('cheaper days are said, taken with one press, undone and saved', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const asked = await prices(page, { 'LIS-VIE': { [-1]: 40 }, 'VIE-LIS': { 9: 30 } });
  const id = await savedWith(user, [Alder.id]);
  await page.goto(`/trips/${id}`);
  await expect(cheaper(page)).toContainText(`Leave ${dayText(on(-1))}, return ${dayText(on(9))}: about €190 less`);
  await expect(cheaper(page)).toContainText(`The flights cost about €330 less, 2 more nights about €140 more. ${dayText(on(-1))} and ${dayText(on(9))} are work days.`);
  await expect(cheaper(page)).toContainText(`By the lowest prices of single tickets on ${dayText(serverToday())}, for one person`);
  await cheaper(page).getByText('2 other ways to save').click();
  const others = cheaper(page).getByRole('list', { name: 'Other days that save' }).getByRole('listitem');
  await expect(others).toHaveText([new RegExp(`^Return ${dayText(on(9))}: about €100 less`), new RegExp(`^Leave ${dayText(on(-1))}: about €90 less`)]);
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);

  const done = saved(page);
  await others.last().getByRole('button', { name: `Take: Leave ${dayText(on(-1))}` }).click();
  await expect(page.getByText(span(-1, 8)).first()).toBeVisible();
  await done;
  expect((await prisma.trip.findUniqueOrThrow({ where: { id } })).dayOut).toBe(on(-1));
  await expect(cheaper(page)).toContainText(`Return ${dayText(on(9))}: about €100 less`); // from the same month
  expect(asked).toEqual([`LIS-VIE-${concertDayKey(on(0))}`, `VIE-LIS-${concertDayKey(on(8))}`]);

  const back = saved(page);
  await said(page).getByRole('button', { name: 'Undo' }).click();
  await expect(cheaper(page)).toContainText('about €190 less');
  await back;
  expect((await prisma.trip.findUniqueOrThrow({ where: { id } })).dayOut).toBe(on(0));
});

test('days that save too little are not suggested, and the page says how old the prices are', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  // Less than the night costs; on the day of the concert; four days later
  await prices(page, { 'LIS-VIE': { [-1]: 140, 4: 10 }, 'VIE-LIS': { 12: 10 } });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await expect(page.getByText(`Flying up to 3 days earlier or later saves nothing worth it, by the prices of ${dayText(serverToday())}.`)).toBeVisible();
  await expect(cheaper(page)).toHaveCount(0);
});

test('without prices nothing is said', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.route('**/api/trips/flights/days?**', (route) => route.fulfill({ json: { why: 'limit' } }));
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await expect(page.getByText('Looking for cheaper flights')).toBeVisible();
  await expect(page.getByText('Looking for cheaper flights')).toHaveCount(0);
  await expect(cheaper(page)).toHaveCount(0);
});

test('days before the trip are not suggested over a concert the user is going to', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: -1 } });
  await prisma.userConcert.create({ data: { userId: user.id, concertId: Birch.id, status: 'GOING', createdAt: 0, updatedAt: 0 } });
  await prices(page, { 'LIS-VIE': { [-1]: 10 }, 'VIE-LIS': { 9: 30 } });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await expect(cheaper(page)).toContainText(`Return ${dayText(on(9))}: about €100 less`);
  await expect(cheaper(page)).not.toContainText('Leave');
  await expect(cheaper(page)).not.toContainText('to save');
});

test('a day for which a flight was chosen before is not suggested, other days are', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const { cityNormalizedId: city } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: 'Wien' } });
  const id = await savedWith(user, [Alder.id]);
  const leg = { start: 'home', end: city, day: on(-1), leaves: '10:00', arrives: '14:00', nights: 0, minutes: 240, changes: 0, from: 'LIS', to: 'VIE', lines: ['TP 1'] };
  await prisma.trip.update({ where: { id }, data: { tickets: JSON.stringify([{ by: 'air', euros: 90, name: null, link: null, legs: [leg] }]) } });
  await prices(page, { 'LIS-VIE': { [-1]: 10, 1: 100 } });
  await page.goto(`/trips/${id}`);
  await expect(cheaper(page).getByRole('button', { name: /^Take/ })).toHaveCount(1);
  await expect(cheaper(page).getByRole('button', { name: `Take: Leave ${dayText(on(1))}` })).toBeVisible();
});

const without = (page: Page) => page.getByRole('region', { name: 'Days without a flight' });
/** What is on sale, by the ways asked for: "LIS-VIE,VIE-LIS". */
const onSale = (page: Page, by: Record<string, FlightOffer[]>) => page.route('**/api/trips/flights?**', (route) => {
  const legs = new URL(route.request().url()).searchParams.get('legs')!.split(',').map((l) => l.slice(0, 7)).join();
  return route.fulfill({ json: { offers: by[legs] ?? [] } });
});
const flight = (from: string, to: string, line: string): Journey => ({ leaves: '12:10', arrives: '16:40', nights: 0, minutes: 210, changes: 0, from, to, lines: [line] });

test('a day without a flight is said, and the nearest days with one are offered', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { [-3]: null, [-2]: null, [-1]: 51, 0: null, 1: null, 2: 43, 3: null } });
  const id = await savedWith(user, [Alder.id]);
  await page.goto(`/trips/${id}`);
  await expect(without(page)).toContainText(`No flight LIS → VIE found on ${dayText(on(0))}. The nearest days with one:`);
  await expect(without(page).getByRole('button')).toHaveText([`Leave ${dayText(on(-1))}, from €51`, `Leave ${dayText(on(2))}, from €43`]);
  // The way back has the same price every day, but of the way there nobody can say that
  await expect(page.getByText('saves nothing worth it')).toHaveCount(0);
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);

  const done = saved(page);
  await without(page).getByRole('button', { name: `Leave ${dayText(on(-1))}` }).click();
  await expect(page.getByText(span(-1, 8)).first()).toBeVisible();
  await done;
  await expect(without(page)).toHaveCount(0);
  expect((await prisma.trip.findUniqueOrThrow({ where: { id } })).dayOut).toBe(on(-1));
});

test('a way without a flight on any day near it says so', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.route('**/api/trips/flights/days?**', (route) => route.fulfill({ json: { first: on(-11), last: on(19), seenAt: serverToday(), prices: {} } }));
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await expect(without(page)).toContainText(`No flight LIS → VIE found on ${dayText(on(0))}, nor up to 3 days earlier or later on a day that suits the trip.`);
  await expect(without(page)).toContainText(`No flight VIE → LIS found on ${dayText(on(8))}, nor`);
  await expect(page.getByText('saves nothing worth it')).toHaveCount(0);
});

test('choosing a flight on a day without one leads to the days that have one', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { 0: null, 1: 43 }, 'VIE-LIS': { 8: 60 } });
  await onSale(page, {});
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const there = page.getByRole('group', { name: 'Choose for Lisbon → Wien' });
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('No flights found for these days.');
  await expect(there).toContainText(`No flight LIS → VIE found on ${dayText(on(0))}. The nearest days with one:`);
  await expect(there.getByRole('group', { name: 'Single tickets' })).toHaveText(`A single ticket VIE → LIS on ${dayText(on(8))}: from about €60.`);
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
  await there.getByRole('button', { name: `Leave ${dayText(on(1))}, from €43` }).click();
  await expect(page.getByText(span(1, 8)).first()).toBeVisible();
});

test('without a ticket for both ways, or when two cost less, each way is chosen by itself, of any airline', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { 0: 40 }, 'VIE-LIS': { 8: 60 } });
  await onSale(page, {
    'LIS-VIE': [{ euros: 40, name: 'First Air', legs: [flight('LIS', 'VIE', 'XX 1')] }],
    'BTS-LIS': [{ euros: 60, name: 'Other Air', legs: [flight('BTS', 'LIS', 'YY 2')] }],
  });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const [there, back] = ['Lisbon → Wien', 'Wien → Lisbon'].map((way) => page.getByRole('group', { name: `Choose for ${way}` }));
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('Two single tickets, also of different airlines: from about €100 together.');
  await back.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(back.getByRole('button', { name: 'There and back' })).toHaveAttribute('aria-pressed', 'true');
  await back.getByLabel('Airport for Wien').selectOption('BTS');
  await there.getByRole('button', { name: 'See the flights there by themselves' }).click();
  await there.getByRole('button', { name: /^Choose Flight XX 1/ }).click();
  // The way back is looked for by itself at once, also when it was open before, and from the airport chosen there
  await expect(back.getByRole('button', { name: 'Only back' })).toHaveAttribute('aria-pressed', 'true');
  await back.getByRole('button', { name: /^Choose Flight YY 2/ }).click();
  const costs = page.getByRole('region', { name: 'What it costs' });
  await expect(costs).toContainText('The ways there and back cost what you chose.');
});

test('two single tickets are named next to a dearer one for both ways, not next to a cheaper one', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { 0: 40 }, 'VIE-LIS': { 8: 60 } });
  const both = [flight('LIS', 'VIE', 'XX 1'), flight('VIE', 'LIS', 'XX 2')];
  await onSale(page, { 'LIS-VIE,VIE-LIS': [{ euros: 150, name: null, legs: both }] });
  const url = `/trips/${await savedWith(user, [Alder.id])}`;
  await page.goto(url);
  const there = page.getByRole('group', { name: 'Choose for Lisbon → Wien' });
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('from about €100 together');
  await expect(there.getByRole('button', { name: /^Choose Flight XX 1 and XX 2/ })).toBeVisible();

  await onSale(page, { 'LIS-VIE,VIE-LIS': [{ euros: 105, name: null, legs: both }] });
  await page.goto(url);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('€105');
  await expect(there).toContainText('Comparing with single tickets…');
  await expect(there).not.toContainText('Comparing');
  await expect(there.getByRole('group', { name: 'Single tickets' })).toHaveCount(0);
  await expect(there).not.toContainText('could not');
});

test('when the days around or single tickets could not be looked at, the chooser says so and asks again', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { 0: null, 1: 43 }, 'VIE-LIS': { 8: 60 } });
  await onSale(page, {});
  const url = `/trips/${await savedWith(user, [Alder.id])}`;
  const there = page.getByRole('group', { name: 'Choose for Lisbon → Wien' });
  const failing = () => page.route('**/api/trips/flights/days?**', (route) => route.fulfill({ json: { why: 'failed' } }), { times: 2 });
  await page.goto(url);
  await expect(without(page)).toBeVisible(); // the page has its answers
  await failing();
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('The days around could not be looked at.');
  await there.getByRole('button', { name: 'Try again' }).click();
  await expect(there.getByRole('button', { name: `Leave ${dayText(on(1))}, from €43` })).toBeVisible();

  await prices(page, { 'LIS-VIE': { 0: 40 }, 'VIE-LIS': { 8: 60 } });
  await onSale(page, { 'LIS-VIE,VIE-LIS': [{ euros: 150, name: null, legs: [flight('LIS', 'VIE', 'XX 1'), flight('VIE', 'LIS', 'XX 2')] }] });
  await page.goto(url);
  await expect(page.getByText('saves nothing worth it')).toBeVisible();
  await failing();
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('Single tickets could not be compared.');
  await there.getByRole('button', { name: 'Try again' }).click();
  await expect(there).toContainText('from about €100 together');
});

test('single tickets are compared when nothing is chosen for these ways, also after a chosen one no longer fits', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { 0: 40, 1: 40 }, 'VIE-LIS': { 8: 60 } });
  await onSale(page, { 'LIS-VIE,VIE-LIS': [{ euros: 150, name: null, legs: [flight('LIS', 'VIE', 'XX 1'), flight('VIE', 'LIS', 'XX 2')] }] });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const there = page.getByRole('group', { name: 'Choose for Lisbon → Wien' });
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('from about €100 together');
  await there.getByRole('button', { name: /^Choose Flight XX 1/ }).click();
  await there.getByRole('button', { name: 'Choose another' }).click();
  await expect(there).toContainText('€150');
  await expect(there).not.toContainText('Comparing');
  await expect(there.getByRole('group', { name: 'Single tickets' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Leave a day later' }).click();
  await expect(page.getByRole('list', { name: 'Chosen, but not in this plan' })).toBeVisible();
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('from about €100 together');
});

test('single tickets are not asked for for airports the page has not looked at', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const asked = await prices(page, {});
  await onSale(page, { 'FAO-VIE,VIE-FAO': [{ euros: 150, name: null, legs: [flight('FAO', 'VIE', 'XX 1'), flight('VIE', 'FAO', 'XX 2')] }] });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await expect(page.getByText('saves nothing worth it')).toBeVisible();
  const there = page.getByRole('group', { name: 'Choose for Lisbon → Wien' });
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await there.getByLabel('Home airport').selectOption('FAO');
  await expect(there).toContainText('€150');
  await expect(there).not.toContainText('Comparing');
  expect(asked.filter((leg) => leg.includes('FAO'))).toEqual([]);
});

test('nor when the plan flies home to another airport than it leaves from', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 3 }, Birch: { city: 'Praha', day: 6 } });
  const birch = await prisma.concert.findUniqueOrThrow({ where: { id: Birch.id }, include: { cityMapping: true } });
  const now = serverToday();
  await prisma.flightOffer.create({ data: {
    concertId: birch.id, origin: 'FAO', kind: 'month', tripKey: tripKey(birch), nextAt: now + 60 * DAY, checkedAt: now, destination: 'PRG', price: 90, outMinutes: 200, backMinutes: 200, outStops: 0, backStops: 0,
    outDay: on(5), firstNight: on(5), backDay: on(7), fits: true, pricedAt: now,
  } });
  const asked = await prices(page, { 'LIS-VIE': { 0: 40 }, 'PRG-FAO': { 8: 60 } });
  await onSale(page, { 'LIS-VIE,PRG-LIS': [{ euros: 350, name: null, legs: [flight('LIS', 'VIE', 'XX 1'), flight('PRG', 'LIS', 'XX 2')] }] });
  await page.goto(`/trips/${await savedWith(user, [Alder.id, Birch.id])}`);
  await expect(page.getByText('saves nothing worth it')).toBeVisible();
  const there = page.getByRole('group', { name: 'Choose for Lisbon → Wien' });
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there).toContainText('€350');
  await expect(there).not.toContainText('Comparing');
  expect(asked.map((leg) => leg.slice(0, 7)).sort()).toEqual(['LIS-VIE', 'PRG-FAO']);
});

test('prices that could not be loaded are said, and asked for again', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { [-1]: 40 } });
  // The app fails for one way, the source for the other
  let n = 0;
  await page.route('**/api/trips/flights/days?**', (route) => route.fulfill(n++ === 0 ? { status: 500, json: {} } : { json: { why: 'failed' } }), { times: 2 });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await expect(page.getByText('Flight prices of other days could not be loaded.')).toBeVisible();
  await noSeriousProblems(page);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(cheaper(page)).toContainText(`Leave ${dayText(on(-1))}: about €90 less`);
});
