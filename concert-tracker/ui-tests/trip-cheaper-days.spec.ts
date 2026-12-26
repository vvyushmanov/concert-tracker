/** When flying a few days earlier or later is cheaper, a trip says so (#392). The prices are made up here: nobody is asked. */
import type { Locator, Page } from '@playwright/test';
import { concertDayKey, serverToday } from '../lib/concertDates';
import type { FlightOffer, Journey } from '../lib/trips/tickets';
import { tripKey } from '../lib/flights/rules';
import { dayText } from '../lib/trips/view';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
import { DAY, flyFrom, on, savedWith, shows, span } from './trip-shows';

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
  await expect(without(page).getByRole('button')).toHaveText([`Leave ${dayText(on(-1))}, from €51`, `Leave ${dayText(on(2))}, from €43`, 'Look at all airports']);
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

test('a day without a flight: one press looks at all airports, and what is picked holds for both ways', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const asked = await prices(page, { 'LIS-VIE': { 0: null } });
  const ways = (home: string, city: string, line: string) => [flight(home, city, `${line} 1`), flight(city, home, `${line} 2`)];
  const sold: Record<string, FlightOffer[]> = {
    'LIS-BTS,BTS-LIS': [{ euros: 100, name: null, legs: ways('LIS', 'BTS', 'BB') }],
    'FAO-VIE,VIE-FAO': [{ euros: 90, name: null, legs: ways('FAO', 'VIE', 'FF') }],
  };
  await page.route('**/api/trips/flights?**', (route) => {
    const legs = new URL(route.request().url()).searchParams.get('legs')!.split(',').map((l) => l.slice(0, 7)).join();
    return route.fulfill({ json: legs === 'FAO-BTS,BTS-FAO' ? { why: 'failed' } : { offers: sold[legs] ?? [] } });
  });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await without(page).getByRole('button', { name: 'Look at all airports' }).click();
  const [there, back] = ['Lisbon → Wien', 'Wien → Lisbon'].map((way) => page.getByRole('group', { name: `Choose for ${way}` }));
  await expect(there).toBeInViewport();
  // Faro is much further from home than Bratislava from Wien
  await expect(there.getByRole('list', { name: 'Flights from Lisbon to Wien and back' }).getByRole('listitem')).toHaveText([/^€100.*BB 1: LIS → BTS/, /^€90.*FF 1: FAO → VIE/]);
  await expect(there).toContainText('No answer about flights. Not looked at: FAO → BTS.');
  await expect(there.getByRole('button', { name: 'Look at all airports' })).toHaveCount(0);
  await expect(there.getByRole('link', { name: 'Search LIS → BTS on Aviasales' })).toBeVisible();
  await there.locator('summary').filter({ hasText: 'Airports for Wien' }).click();
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);

  sold['FAO-BTS,BTS-FAO'] = [];
  await page.route('**/api/trips/flights?**', (route) => route.fulfill({ json: { offers: [] } }));
  await there.getByRole('button', { name: 'Try again' }).click();
  await expect(there).not.toContainText('Not looked at');
  await expect(there.getByRole('listitem')).toHaveCount(2); // those there are weren't asked for again

  await back.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(back.locator('summary').filter({ hasText: 'Home airports' })).toHaveText(/LIS, FAO \(2 of 2\)/);
  await flyFrom(back, { 'Home airports': '' });
  await expect(there).toContainText('Choose an airport on each side.');
  await expect(there.getByRole('listitem')).toHaveCount(0);
  expect(asked.filter((leg) => /FAO|BTS/.test(leg))).toEqual([]);
});

const chooser = (page: Page, way = 'Lisbon → Wien') => page.getByRole('group', { name: `Choose for ${way}` });
const airportsOf = (choose: Locator, name: string) => choose.locator('summary').filter({ hasText: name });

test('all airports of one side, or of both, in the chooser itself', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, {});
  await onSale(page, { 'LIS-VIE,VIE-LIS': [{ euros: 150, name: null, legs: [flight('LIS', 'VIE', 'XX 1'), flight('VIE', 'LIS', 'XX 2')] }] });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const there = chooser(page);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  const summary = airportsOf(there, 'Airports for Wien');
  await expect(summary).toHaveText(/VIE \(1 of \d\)/);
  await summary.click();
  const boxes = there.getByRole('group', { name: 'Airports for Wien' });
  await expect(boxes).toContainText('BTS, M. R. Štefánik · 62 km');
  await boxes.getByRole('checkbox', { name: 'All' }).check();
  await expect(summary).toHaveText(/VIE, BTS.* \((\d) of \1\)/);
  await expect(boxes.getByRole('checkbox', { checked: false })).toHaveCount(0);
  await expect(airportsOf(there, 'Home airports')).toContainText('LIS (1 of 2)');
  await boxes.getByRole('checkbox', { name: 'All' }).uncheck();
  await expect(boxes.getByRole('checkbox', { checked: true })).toHaveCount(1);
  await expect(boxes.getByRole('checkbox', { name: /^VIE/ })).toBeChecked();

  await there.getByRole('button', { name: 'Look at all airports' }).click();
  await expect(summary).toHaveText(/\((\d) of \1\)/);
  await expect(airportsOf(there, 'Home airports')).toContainText('LIS, FAO (2 of 2)');
  await expect(there.getByRole('button', { name: 'Look at all airports' })).toHaveCount(0);
});

test('when the other airports could not be loaded, the plan’s own is still looked at', async ({ page, user, allowErrors }) => {
  allowErrors(/ERR_FAILED/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { 0: null } });
  await onSale(page, { 'LIS-VIE,VIE-LIS': [{ euros: 150, name: null, legs: [flight('LIS', 'VIE', 'XX 1'), flight('VIE', 'LIS', 'XX 2')] }] });
  await page.route('**/api/trips/airports?**', (route) => route.abort());
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  await without(page).getByRole('button', { name: 'Look at all airports' }).click();
  await expect(chooser(page)).toContainText('Which other airports there are could not be loaded.');
  await expect(chooser(page).getByRole('button', { name: /^Choose Flight XX 1/ })).toBeVisible();
});

test('flights that come in later leave each button to its flight; the rest comes in steps', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, {});
  const many = (city: string, from: number): FlightOffer[] => Array.from({ length: 20 }, (_, i) => ({ euros: from + i, name: null, legs: [flight('LIS', city, `${city} ${i}`), flight(city, 'LIS', `${city} ${i + 50}`)] }));
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/trips/flights?**', async (route) => {
    const isLate = route.request().url().includes('BTS');
    if (isLate) await held;
    await route.fulfill({ json: { offers: isLate ? many('BTS', 40) : many('VIE', 100) } });
  });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const there = chooser(page);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await flyFrom(there, { 'Airports for Wien': 'VIE BTS' });
  await expect(there).toContainText('1 of 2 pairs of airports looked at');
  const offers = there.getByRole('listitem');
  await there.getByRole('button', { name: '14 more' }).click();
  const first = there.getByRole('button', { name: /^Choose Flight VIE 0 / });
  const button = await first.elementHandle();
  answer();
  await expect(offers.first()).toContainText('€40');
  expect(await button!.getAttribute('aria-label')).toMatch(/^Choose Flight VIE 0 /);
  await expect(offers).toHaveCount(30);
  await there.getByRole('button', { name: '10 more' }).click();
  await expect(offers).toHaveCount(40);
  await expect(there.getByRole('button', { name: /^\d+ more$/ })).toHaveCount(0);
  await first.click();
  await expect(there.locator('xpath=..')).toContainText('VIE 0: LIS → VIE');
});

test('two single tickets may be of different airports', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prices(page, { 'LIS-VIE': { 0: 40 }, 'LIS-BTS': { 0: 70 }, 'VIE-LIS': { 8: 90 }, 'BTS-LIS': { 8: 30 } });
  await onSale(page, { 'LIS-VIE': [{ euros: 40, name: null, legs: [flight('LIS', 'VIE', 'XX 1')] }], 'LIS-BTS': [{ euros: 70, name: null, legs: [flight('LIS', 'BTS', 'YY 1')] }] });
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const there = chooser(page);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await flyFrom(there, { 'Airports for Wien': 'VIE BTS' });
  await expect(there).toContainText('Two single tickets, LIS → VIE and BTS → LIS, also of different airlines: from about €70 together.');
  await there.getByRole('button', { name: 'See the flights there by themselves' }).click();
  await expect(there.getByRole('list', { name: 'Flights from Lisbon to Wien' }).getByRole('listitem')).toHaveText([/€40.*LIS → VIE/, /€70.*LIS → BTS/]);
});

test('home from another city: its airport stays, and no flight goes from an airport to itself', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 3 }, Birch: { city: 'Praha', day: 6 } });
  await prices(page, {});
  const asked: string[] = [];
  await page.route('**/api/trips/flights?**', (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('legs')!.split(',').map((l) => l.slice(0, 7)).join());
    return route.fulfill({ json: { offers: [] } });
  });
  // One of the home airports is the one it flies home from
  await page.route('**/api/trips/airports?**', (route) => route.fulfill({ json: { home: [{ code: 'LIS', name: 'Lisbon', km: 7 }, { code: 'PRG', name: 'Prague', km: 90 }], city: [{ code: 'VIE', name: 'Vienna', km: 18 }] } }));
  await page.goto(`/trips/${await savedWith(user, [Alder.id, Birch.id])}`);
  const there = chooser(page);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await there.getByRole('button', { name: 'Look at all airports' }).click();
  await expect(there).toContainText('No flights found for these days.');
  expect(new Set(asked)).toEqual(new Set(['LIS-VIE,PRG-LIS']));
  await flyFrom(there, { 'Home airports': 'PRG' });
  await expect(there).toContainText('One of these flights would end where it begins. Choose another airport, or only there.');
  await there.getByRole('button', { name: 'Only there' }).click();
  await expect(there).toContainText('No flights found for these days.');
  expect(asked).toContain('PRG-VIE');
});

test('home from another city: the ride to its airport counts once, also when one lands there', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 3 }, Birch: { city: 'Praha', day: 6 } });
  await prices(page, {});
  const back = flight('PRG', 'LIS', 'XX 9');
  await onSale(page, {
    'LIS-VIE,PRG-LIS': [{ euros: 150, name: null, legs: [flight('LIS', 'VIE', 'XX 1'), back] }],
    'LIS-PRG,PRG-LIS': [{ euros: 100, name: null, legs: [flight('LIS', 'PRG', 'XX 2'), back] }],
  });
  // Two hours by land are worth €30, twice that would be more than it saves
  await page.route('**/api/trips/airports?**', (route) => route.fulfill({ json: { home: [{ code: 'LIS', name: 'Lisbon', km: 7 }], city: [{ code: 'VIE', name: 'Vienna', km: 0 }, { code: 'PRG', name: 'Prague', km: 160 }] } }));
  await page.goto(`/trips/${await savedWith(user, [Alder.id, Birch.id])}`);
  const there = chooser(page);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await there.getByRole('button', { name: 'Look at all airports' }).click();
  await expect(there.getByRole('listitem')).toHaveText([/€100.*LIS → PRG/, /€150.*LIS → VIE/]);
});

test('only the airports that were looked at are said to have no flight', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const none = Object.fromEntries([-3, -2, -1, 0, 1, 2, 3].map((n) => [n, null]));
  await prices(page, { 'LIS-VIE': none, 'FAO-BTS': none });
  await page.route('**/api/trips/flights?**', (route) => route.fulfill({ json: /LIS-BTS|FAO-VIE/.test(route.request().url()) ? { why: 'limit' } : { offers: [] } }));
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const there = chooser(page);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await flyFrom(there, { 'Airports for Wien': 'VIE BTS', 'Home airports': 'LIS FAO' });
  await expect(there).toContainText('Not looked at: LIS → BTS, FAO → VIE.');
  await expect(there).toContainText(`No flight LIS → VIE and FAO → BTS found on ${dayText(on(0))}, nor`);
});

test('without a flight from any of several airports, the nearest days say which one theirs is from', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const never = Object.fromEntries([-3, -2, -1, 0, 1, 2, 3].map((n) => [n, null]));
  await prices(page, { 'LIS-VIE': { ...never, 1: 43 }, 'LIS-BTS': { ...never, [-1]: 35, 1: 60 } });
  await onSale(page, {});
  await page.goto(`/trips/${await savedWith(user, [Alder.id])}`);
  const there = page.getByRole('group', { name: 'Choose for Lisbon → Wien' });
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await flyFrom(there, { 'Airports for Wien': 'VIE BTS' });
  const days = there.getByRole('group', { name: 'Days with a flight from LIS to VIE and BTS' });
  await expect(days).toContainText(`No flight from LIS to VIE and BTS found on ${dayText(on(0))}. The nearest days with one:`);
  await expect(days.getByRole('button')).toHaveText([`Leave ${dayText(on(-1))}, LIS → BTS from €35`, `Leave ${dayText(on(1))}, LIS → VIE from €43`]);
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
  await days.getByRole('button').first().click();
  await expect(page.getByText(span(-1, 8)).first()).toBeVisible();
  // The airports stay
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(there.locator('summary').filter({ hasText: 'Airports for Wien' })).toContainText('VIE, BTS');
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
  await there.getByRole('button', { name: 'See the flights there by themselves' }).click();
  await there.getByRole('button', { name: /^Choose Flight XX 1/ }).click();
  // The way back is looked for by itself at once, also when it was open before, and from any airport
  await expect(back.getByRole('button', { name: 'Only back' })).toHaveAttribute('aria-pressed', 'true');
  await flyFrom(back, { 'Airports for Wien': 'BTS' });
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
  await flyFrom(there, { 'Home airports': 'FAO' });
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
