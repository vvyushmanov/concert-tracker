/**
 * Flights, trains and buses of a trip, opened from their day, chosen and kept (#357, #358). Nobody is asked here: what is
 * on sale is in the tables already. Each test has weeks of its own, since those are everybody's.
 */
import type { Locator, Page } from '@playwright/test';
import { concertDayKey, serverToday } from '../lib/concertDates';
import { euros } from '../lib/flights/view';
import { retryWrite } from '../lib/retryWrite';
import type { FlightOffer, Journey } from '../lib/trips/tickets';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
import { conn, DAY, flyFrom, known, on, place, savedWith, shows } from './trip-shows';

const dayRow = (page: Page, n: number) => page.getByRole('list', { name: 'Day by day' }).locator('> li').nth(n);
const costs = (page: Page) => page.getByRole('region', { name: 'What it costs' });
const said = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Close' }) });
const saved = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/trips\/\d+$/.test(r.url()) && r.ok());
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
};
const flight = (from: string, to: string, lines: string[], leaves = '12:10', arrives = '16:40', more: Partial<Journey> = {}): Journey =>
  ({ leaves, arrives, nights: 0, minutes: 210, changes: lines.length - 1, from, to, lines, ...more });
/** On sale for these ways, `LIS-VIE` on the nth day. */
async function onSale(ways: [route: string, day: number][], offers: FlightOffer[]) {
  const legs = ways.map(([route, n]) => `${route}-${concertDayKey(on(n))}`).join(',');
  const data = { offers: JSON.stringify(offers.map((o) => ({ id: null, ...o }))), askedAt: Math.floor(Date.now() / 1000) };
  await retryWrite(() => prisma.flightSearch.upsert({ where: { legs }, update: data, create: { legs, ...data } }));
}
const total = (box: Locator) => box.locator('dd').last();

test('a flight there and back is opened from its day, chosen, counted and saved', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 116 } });
  await onSale([['LIS-VIE', 112], ['VIE-LIS', 120]], [
    { euros: 178, name: 'TAP Air Portugal', legs: [flight('LIS', 'VIE', ['TP 1274']), flight('VIE', 'LIS', ['TP 1273'], '17:30', '20:20')] },
    { euros: 141, name: 'Lufthansa', legs: [flight('LIS', 'VIE', ['LH 1173', 'LH 1238'], '19:30', '08:20', { nights: 1, minutes: 710 }), flight('VIE', 'LIS', ['LH 1235', 'LH 1172'], '06:10', '12:05')] },
  ]);
  await page.goto(`/trips/plan?must=${Alder.id}&len=week`);
  const there = dayRow(page, 0);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  const list = there.getByRole('list', { name: 'Flights LIS to VIE, VIE to LIS' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('listitem').first()).toContainText(/€178 · TAP Air Portugal12:10 – 16:40 · 3\.5 h, directTP 1274: LIS → VIE17:30 – 20:20 · 3\.5 h, directTP 1273: VIE → LIS/);
  await expect(list.getByRole('listitem').last()).toContainText('19:30 – 08:20 the next day · 12 h, 1 stop');
  await expect(there.getByRole('link', { name: 'Search on Aviasales' })).toHaveAttribute('href', /^https:\/\/www\.aviasales\.com\/search\/LIS\d{4}VIE\d{4}1$/);
  await fine(page);

  await list.getByRole('button', { name: 'Choose Flight TP 1274 and TP 1273, €178' }).click();
  await expect(said(page)).toContainText('Flight TP 1274 and TP 1273 chosen');
  await expect(there).toContainText('12:10 – 16:40 · 3.5 h, direct · €178 for both ways');
  await expect(there).toContainText('TP 1274: LIS → VIE · TAP Air Portugal');
  await expect(dayRow(page, 8)).toContainText('17:30 – 20:20 · 3.5 h, direct · €178 for both ways');
  await expect(costs(page)).toContainText('The ways there and back cost what you chose.');
  await expect(costs(page)).toContainText(euros(178));
  await fine(page);
  const sum = await total(costs(page)).innerText();

  await page.reload();
  await expect(there).toContainText('Chosen');
  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(page).toHaveURL(/\/trips\/\d+$/);
  await expect(there).toContainText('TP 1274: LIS → VIE');
  await expect(total(costs(page))).toHaveText(sum);
  await expect(page.getByRole('region', { name: 'Flight price' })).toHaveCount(0);

  // Taken away on one of the two days, it is gone from both; and it comes back
  const done = saved(page);
  await dayRow(page, 8).getByRole('button', { name: 'Remove' }).click();
  await expect(there).not.toContainText('Chosen');
  await done;
  const again = saved(page);
  await said(page).getByRole('button', { name: 'Undo' }).click();
  await expect(there).toContainText('Chosen');
  await again;
  await page.reload();
  await expect(there).toContainText('TP 1274: LIS → VIE');
  await page.goto('/trips');
  await expect(page.getByRole('list', { name: 'Trips to come' })).toContainText(sum);
});

test('only the way there: another price, and one that comes too late for the concert goes last', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 123 } });
  const there = (n: string, leaves: string, arrives: string, nights = 0) => flight('LIS', 'VIE', [n], leaves, arrives, { nights });
  const back = flight('VIE', 'LIS', ['XX 7'], '17:30', '20:20');
  const late = there('XX 9', '23:00', '19:30', 3);
  await onSale([['LIS-VIE', 119], ['VIE-LIS', 127]], []);
  await onSale([['LIS-VIE', 120], ['VIE-LIS', 127]], [{ euros: 30, name: null, legs: [late, back] }, { euros: 99, name: null, legs: [there('XX 1', '08:00', '12:30'), back] }]);
  await onSale([['LIS-VIE', 120]], [{ euros: 20, name: null, legs: [late] }, { euros: 60, name: null, legs: [there('XX 1', '08:00', '12:30')] }, { euros: 75, name: null, legs: [there('XX 2', '14:00', '18:30')] }]);
  await page.goto(`/trips/plan?must=${Alder.id}&len=week`);
  const out = dayRow(page, 0);
  await out.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(out).toContainText('No flights found for these days.');
  await page.getByRole('button', { name: 'Leave a day later' }).click();

  // From the day of the way back one sees it, too
  const home = dayRow(page, 7);
  await home.getByRole('button', { name: 'Choose a flight' }).click();
  const both = home.getByRole('list', { name: 'Flights LIS to VIE, VIE to LIS' }).getByRole('listitem');
  await expect(both).toHaveText([/€99/, /€30.*too late for the concert/]);

  await out.getByRole('button', { name: 'Choose a flight' }).click();
  await out.getByRole('button', { name: 'Only there' }).click();
  const offers = out.getByRole('list', { name: 'Flights LIS to VIE' }).getByRole('listitem');
  await expect(offers).toHaveText([/€60/, /€75/, /€20.*There at 19:30 3 days later, too late for the concert/]);
  await offers.filter({ hasText: 'XX 2' }).getByRole('button', { name: /^Choose/ }).click();
  await expect(out).toContainText('14:00 – 18:30 · 3.5 h, direct · €75');
  await expect(home).not.toContainText('Chosen');
  await expect(costs(page)).toContainText('The way there costs what you chose, the way back is estimated.');
});

test('from another airport, and to another one', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 151 } });
  await onSale([['LIS-VIE', 147], ['VIE-LIS', 155]], []);
  await onSale([['LIS-BTS', 147], ['BTS-LIS', 155]], []);
  await onSale([['FAO-BTS', 147], ['BTS-FAO', 155]], [
    { euros: 50, name: null, legs: [flight('FAO', 'BTS', ['XX 9'], '23:00', '17:50', { nights: 4 }), flight('BTS', 'FAO', ['XX 4'])] },
    { euros: 64, name: null, legs: [flight('FAO', 'BTS', ['XX 3']), flight('BTS', 'FAO', ['XX 4'])] },
  ]);
  await page.goto(`/trips/plan?must=${Alder.id}&len=week`);
  const there = dayRow(page, 0);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  // Seen from the way back, too: the cheaper one lands before six, but far from the city
  const home = dayRow(page, 8);
  await home.getByRole('button', { name: 'Choose a flight' }).click();
  for (const row of [home, there]) {
    // The second time they are chosen already
    if (row === home) await flyFrom(row, { 'Airports for Wien': 'BTS', 'Home airports': 'FAO' });
    await expect(row.getByRole('list', { name: 'Flights FAO to BTS, BTS to FAO' }).getByRole('listitem')).toHaveText([/€64/, /€50.*Lands at 17:50 4 days later, 62 km from the city: too late for the concert/]);
  }
  await expect(there.getByRole('link', { name: 'Search on Aviasales' })).toHaveAttribute('href', /\/FAO\d{4}BTS\d{4}1$/);
  await there.getByRole('button', { name: /^Choose Flight XX 3/ }).click();
  await expect(there).toContainText('XX 3: FAO → BTS');
});

test('during the trip the flight back gets its price, on the ticket for both ways', async ({ page, user }) => {
  const now = (serverToday() - on(0)) / DAY;
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: now + 1 } });
  const { cityNormalizedId } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: 'Wien' } });
  const legs = [
    { start: 'home', end: cityNormalizedId, day: on(now - 2), ...flight('LIS', 'VIE', ['TP 1274']) },
    { start: cityNormalizedId, end: 'home', day: on(now + 3), ...flight('VIE', 'LIS', ['TP 1273'], '17:30', '20:20') },
  ];
  const id = await savedWith(user, [Alder.id]);
  await prisma.trip.update({ where: { id }, data: { dayOut: on(now - 2), dayBack: on(now + 3), tickets: JSON.stringify([{ by: 'air', legs, euros: null, name: null, link: null }]) } });
  await page.goto(`/trips/${id}`);
  const back = dayRow(page, 5);
  await expect(dayRow(page, 0)).toContainText('TP 1274: LIS → VIE');
  await expect(dayRow(page, 0).getByRole('button')).toHaveCount(0);
  await back.getByRole('button', { name: 'Add its price' }).click();
  const form = back.getByRole('form', { name: 'Enter by hand' });
  await expect(form.getByRole('group')).toHaveCount(3);
  await form.getByLabel('Price', { exact: true }).fill('210');
  const done = saved(page);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(back).toContainText('17:30 – 20:20 · 3.5 h, direct · €210 for both ways');
  await done;
  await back.getByRole('button', { name: 'Choose another' }).click();
  await back.getByRole('button', { name: 'Enter by hand' }).click();
  await expect(form.getByRole('checkbox', { name: /^One ticket/ })).toHaveCount(0);
});

test('a train is chosen and gets its price; on another day it is said to fit no more', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 67 }, Birch: { city: 'Praha', day: 69 } });
  await known(await place('Wien'), await place('Praha'), 68, 'evening', [conn('18:10', '22:23', 253, 'RJX 52'), conn('17:30', '21:50', 260, 'FlixBus 903', { changes: 1 })]);
  await page.goto(`/trips/plan?must=${Alder.id}&must=${Birch.id}`);
  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(page).toHaveURL(/\/trips\/\d+$/);
  const ride = dayRow(page, 5);
  await ride.getByRole('button', { name: 'Choose a train or bus' }).click();
  await expect(ride.getByRole('list', { name: 'Trains and buses from Wien to Praha' }).getByRole('listitem')).toHaveText([/^17:30 – 21:50/, /^18:10 – 22:23/]);
  await expect(ride.getByRole('link', { name: 'More on Google Maps' })).toHaveAttribute('href', new RegExp(`/maps/dir/Wien%2C%20Austria/Praha%2C%20Czech%20Republic/data=.*8j${on(68) + 17 * 3600}!3e3`));
  await fine(page);
  let done = saved(page);
  await ride.getByRole('button', { name: 'Choose FlixBus 903 at 17:30' }).click();
  await expect(ride).toContainText(/17:30 – 21:50 · 4\.3 h, 1 changeFlixBus 903: Wien Hbf → Praha hl\.n\.Chosen/);
  await done;
  await expect(costs(page)).toContainText('Rides between cities are worked out from the distance.');

  await ride.getByRole('button', { name: 'Add its price' }).click();
  const form = ride.getByRole('form', { name: 'Enter by hand' });
  await expect(form.getByLabel('Number')).toHaveValue('FlixBus 903');
  await form.getByLabel('Price', { exact: true }).fill('624.90');
  await form.getByLabel('Currency').selectOption('CZK');
  await form.getByLabel('Link').fill('https://example.org/my-ticket');
  await fine(page);
  done = saved(page);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(ride).toContainText(/4\.3 h, 1 change · CZK\s624\.90 \(~€25\)/);
  await done;
  await expect(ride.getByRole('link', { name: 'Your link' })).toHaveAttribute('href', 'https://example.org/my-ticket');
  await expect(costs(page)).toContainText('Rides between cities cost what you chose.');

  done = saved(page);
  await page.getByRole('button', { name: `Take out ${Birch.name}` }).click();
  const loose = page.getByRole('list', { name: 'Chosen, but not in this plan' });
  await expect(loose).toContainText('FlixBus 903');
  await expect(loose).toContainText('the trip has no such way any more');
  await done;
  await page.reload();
  await expect(loose).toContainText('FlixBus 903');
  await fine(page);
  done = saved(page);
  await loose.getByRole('button', { name: 'Remove FlixBus 903' }).click();
  await expect(loose).toHaveCount(0);
  await done;
});

test('a flight entered by hand, there and back on one ticket; without a source the page says so', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 11 } });
  await page.goto(`/trips/plan?must=${Alder.id}&len=week`);
  const back = dayRow(page, 8);
  await back.getByRole('button', { name: 'Choose a flight' }).click();
  await expect(back).toContainText('Flights can’t be looked up on this server.');
  await expect(back.getByRole('link', { name: 'Search on Aviasales' })).toBeVisible();
  await back.getByRole('button', { name: 'Enter by hand' }).click();
  const form = back.getByRole('form', { name: 'Enter by hand' });
  await expect(form.getByRole('radio', { name: 'Flight' })).toBeChecked();
  await form.getByLabel('Leaves').fill('17:30');
  await form.getByLabel('Arrives', { exact: true }).fill('20:20');
  await form.getByRole('checkbox', { name: 'One ticket for Lisbon → Wien and back' }).check();
  const [out, home] = [form.getByRole('group', { name: /^Lisbon → Wien/ }), form.getByRole('group', { name: /^Wien → Lisbon/ })];
  await expect(home.getByLabel('Leaves')).toHaveValue('17:30');
  await out.getByLabel('Leaves').fill('22:00');
  await out.getByLabel('Arrives', { exact: true }).fill('02:30');
  await out.getByLabel('Arrives the next day').check();
  await out.getByLabel('Number').fill('XX 12');
  await form.getByLabel('Price', { exact: true }).fill('150');
  await fine(page);
  await form.getByRole('button', { name: 'Choose it' }).click();
  await expect(dayRow(page, 0)).toContainText('22:00 – 02:30 the next day · €150 for both ways');
  await expect(back).toContainText('17:30 – 20:20 · €150 for both ways');
  await expect(back.getByRole('button', { name: 'Where to buy' })).toHaveCount(0);
});

test('where a chosen flight is sold', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 144 } });
  await onSale([['LIS-VIE', 140], ['VIE-LIS', 148]], [{ euros: 178, name: 'TAP', legs: [flight('LIS', 'VIE', ['TP 1274']), flight('VIE', 'LIS', ['TP 1273'], '17:30', '20:20')] }]);
  let sellers: object = { sellers: [{ name: 'TAP', href: 'https://example.org/tap', euros: 181, leg: null }, { name: 'Shop', href: 'https://example.org/shop', euros: null, leg: 1 }] };
  await page.route('**/api/trips/flights/sellers?**', (route) => route.fulfill({ json: sellers }));
  await page.goto(`/trips/plan?must=${Alder.id}&len=week`);
  const there = dayRow(page, 0);
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await there.getByRole('button', { name: /^Choose Flight TP 1274/ }).click();
  const asked = page.waitForRequest(/flights\/sellers/);
  await there.getByRole('button', { name: 'Where to buy' }).click();
  expect(new URL((await asked).url()).searchParams.get('lines')).toBe('TP 1274,TP 1273');
  const list = there.getByRole('list', { name: 'Where to buy' });
  await expect(list.getByRole('link', { name: 'TAP, €181' })).toHaveAttribute('href', 'https://example.org/tap');
  await expect(list.getByRole('link', { name: 'Shop, back only' })).toBeVisible();
  await fine(page);

  sellers = { sellers: [] };
  await dayRow(page, 8).getByRole('button', { name: 'Where to buy' }).click();
  await expect(dayRow(page, 8)).toContainText('We don’t find these flights on sale any more.');
  await expect(dayRow(page, 8).getByRole('link', { name: 'Search on Aviasales' })).toBeVisible();
});
