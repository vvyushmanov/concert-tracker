/** When flying a few days earlier or later is cheaper, a trip says so (#392). The prices are made up here: nobody is asked. */
import type { Page } from '@playwright/test';
import { concertDayKey, serverToday } from '../lib/concertDates';
import { dayText } from '../lib/trips/view';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
import { DAY, on, savedWith, shows, span } from './trip-shows';

const cheaper = (page: Page) => page.getByRole('region', { name: 'Cheaper on other days' });
const said = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Close' }) });
const saved = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/trips\/\d+$/.test(r.url()) && r.ok());
/** €200 on each day, but for these: `{ 'LIS-VIE': { [-1]: 60 } }`, days after SAT. The list is of what was asked for. */
async function prices(page: Page, others: Record<string, Record<number, number>>) {
  const asked: string[] = [];
  await page.route('**/api/trips/flights/days?**', (route) => {
    const leg = new URL(route.request().url()).searchParams.get('leg')!;
    asked.push(leg);
    const days = Array.from({ length: 31 }, (_, i) => i - 11);
    return route.fulfill({ json: { first: on(-11), last: on(19), seenAt: serverToday() + DAY / 2, prices: Object.fromEntries(days.map((n) => [concertDayKey(on(n)), others[leg.slice(0, 7)]?.[n] ?? 200])) } });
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

test('a month without a price for these days says nothing of other days', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.route('**/api/trips/flights/days?**', (route) => route.fulfill({ json: { first: on(-11), last: on(19), seenAt: serverToday(), prices: {} } }));
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await expect(page.getByText('Looking for cheaper flights')).toBeVisible();
  await expect(page.getByText('Looking for cheaper flights')).toHaveCount(0);
  await expect(page.getByText('saves nothing worth it')).toHaveCount(0);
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
