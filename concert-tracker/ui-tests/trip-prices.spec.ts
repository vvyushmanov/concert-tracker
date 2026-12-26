/** Where to stay on a trip, and prices in the currency they were paid in (#391). The seed has the rates: a euro is GEL 2.50 and CZK 25. */
import type { Page } from '@playwright/test';
import { createUser, expect, noSeriousProblems, sideways, signIn, test, prisma } from './fixtures';
import { on, savedWith, shows } from './trip-shows';
import { concertDayKey } from '../lib/concertDates';
import { airport } from '../lib/flights/airports';
import { setDepartures, setHome } from '../lib/homeCity';
import { MAX_STAYS } from '../lib/trips/stays';

const region = (page: Page, name: string) => page.getByRole('region', { name });
const stays = (page: Page) => region(page, 'Where to stay');
const costs = (page: Page) => region(page, 'What it costs');
const said = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Close' }) });
const saved = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/trips\/\d+$/.test(r.url()) && r.ok());
const added = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/settings/currencies') && r.ok());
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
};

test('a bed is looked for in each city, for its nights', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  await page.goto(`/trips/${await savedWith(user, [Alder.id, Birch.id])}`);
  const [wien, praha] = [stays(page).getByRole('listitem', { name: /^Wien/ }), stays(page).getByRole('listitem', { name: /^Praha/ })];
  await expect(wien).toContainText('5 nights');
  await expect(praha).toContainText('3 nights');
  await expect(wien).toContainText('~€350 at your usual €70 a night');
  const booking = new URL((await wien.getByRole('link', { name: 'Booking.com' }).getAttribute('href'))!);
  expect([booking.searchParams.get('ss'), booking.searchParams.get('checkin'), booking.searchParams.get('checkout')]).toEqual(['Wien, Austria', concertDayKey(on(0)), concertDayKey(on(5))]);
  await expect(praha.getByRole('link', { name: 'Airbnb' })).toHaveAttribute('href', new RegExp(`checkin=${concertDayKey(on(5))}&checkout=${concertDayKey(on(8))}`));
  await expect(praha.getByRole('link', { name: 'Google Maps' })).toHaveAttribute('href', /A(\+|%20)Hall/);
  await fine(page);
});

test('the price of housing in the money of the country is converted, kept, and leaves the sum with its nights', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  await page.goto(`/trips/${await savedWith(user, [Alder.id, Birch.id])}`);
  const praha = stays(page).getByRole('listitem', { name: /^Praha/ });
  await expect(costs(page)).toContainText('Housing is your usual €70 a night.');
  await praha.getByRole('button', { name: 'Enter the price for Praha' }).click();
  await praha.getByLabel('Your part, all 3 nights').fill('4000.50');
  await praha.getByLabel('Currency').selectOption('CZK');
  await fine(page);
  let done = saved(page);
  await praha.getByRole('button', { name: 'Save' }).click();
  await expect(praha).toContainText(/CZK\s4,000\.50 \(~€160\) your price/);
  await expect(said(page)).toContainText('Housing in Praha: CZK');
  await expect(costs(page)).toContainText('€510'); // five nights at €70, and €160
  await expect(costs(page)).toContainText('Housing costs what you entered, and your usual €70 a night for the rest.');
  await expect(costs(page).getByRole('link', { name: 'Frankfurter' })).toBeVisible();
  await done;
  await fine(page);
  const sum = await costs(page).locator('dd').last().innerText();
  await page.goto('/trips');
  await expect(page.getByRole('list', { name: 'Trips to come' })).toContainText(sum);
  await page.goBack();

  // Without the concert there are no nights in the city, and undone it is all there again
  done = saved(page);
  await page.getByRole('button', { name: `Take out ${Birch.name}` }).click();
  const loose = page.getByRole('list', { name: 'Prices for nights that are not in this plan' });
  await expect(loose).toContainText(/Praha.*CZK\s4,000\.50.*no such nights there any more/);
  await expect(costs(page)).toContainText('Housing is your usual €70 a night.');
  await fine(page);
  await done;
  done = saved(page);
  await said(page).getByRole('button', { name: 'Undo' }).click();
  await expect(loose).toHaveCount(0);
  await expect(praha).toContainText(/CZK\s4,000\.50/);
  await done;

  // The next price begins with the same currency
  const wien = stays(page).getByRole('listitem', { name: /^Wien/ });
  await wien.getByRole('button', { name: 'Enter the price for Wien' }).click();
  await expect(wien.getByLabel('Currency')).toHaveValue('CZK');
  await wien.getByRole('button', { name: 'Cancel' }).click();

  // Another price instead of the first one
  await praha.getByRole('button', { name: 'Change the price for Praha' }).click();
  await expect(praha.getByLabel(/^Your part/)).toHaveValue('4000.5');
  await expect(praha.getByLabel('Currency')).toHaveValue('CZK');
  await praha.getByLabel(/^Your part/).fill('100');
  await praha.getByLabel('Currency').selectOption('EUR');
  done = saved(page);
  await praha.getByRole('button', { name: 'Save' }).click();
  await expect(praha).toContainText('€100 your price');
  await expect(costs(page)).toContainText('€450'); // five nights at €70, and €100
  await done;
  await page.reload();
  await expect(praha).toContainText('€100 your price');
  await expect(costs(page)).toContainText('€450');

  // Taken away while the trip has no such nights: it doesn't come back with them
  done = saved(page);
  await page.getByRole('button', { name: `Take out ${Birch.name}` }).click();
  await done;
  done = saved(page);
  await loose.getByRole('button', { name: /^Remove the price for Praha/ }).click();
  await expect(loose).toHaveCount(0);
  await done;
  done = saved(page);
  await page.getByRole('button', { name: `Add ${Birch.name}` }).click();
  await expect(praha).toContainText('at your usual €70 a night');
  await done;
  await page.reload();
  await expect(praha).toContainText('at your usual €70 a night');

  // And of nights it has
  await wien.getByRole('button', { name: 'Enter the price for Wien' }).click();
  await wien.getByLabel(/^Your part/).fill('300');
  done = saved(page);
  await wien.getByRole('button', { name: 'Save' }).click();
  await done;
  done = saved(page);
  await wien.getByRole('button', { name: 'Remove the price for Wien' }).click();
  await expect(wien).toContainText('at your usual €70 a night');
  await done;
});

test('a new price begins with the currency of the last one, be it for a bed or a train', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  await page.goto(`/trips/${await savedWith(user, [Alder.id, Birch.id])}`);
  const [wien, praha] = [stays(page).getByRole('listitem', { name: /^Wien/ }), stays(page).getByRole('listitem', { name: /^Praha/ })];
  await wien.getByRole('button', { name: 'Enter the price for Wien' }).click();
  await wien.getByLabel(/^Your part/).fill('300');
  await wien.getByLabel('Currency').selectOption('USD');
  await wien.getByRole('button', { name: 'Save' }).click();
  const ride = page.getByRole('group', { name: 'Choose for Wien → Praha' });
  await ride.getByRole('button', { name: 'Choose a train or bus' }).click();
  await ride.getByRole('button', { name: 'Enter by hand' }).click();
  const form = ride.getByRole('form', { name: 'Enter by hand' });
  await expect(form.getByLabel('Currency')).toHaveValue('USD');
  await form.getByLabel('Leaves').fill('18:10');
  await form.getByLabel('Arrives', { exact: true }).fill('07:20');
  await form.getByLabel('Price', { exact: true }).fill('600');
  await form.getByLabel('Currency').selectOption('CZK');
  await expect(praha).toContainText('3 nights');
  await form.getByRole('checkbox', { name: 'Arrives the next day' }).check();
  await form.getByRole('button', { name: 'Choose it' }).click();
  await expect(form).toHaveCount(0);
  await expect(praha).toContainText('2 nights'); // the first one is on the train
  await expect(costs(page)).toContainText('Housing, 7 nights');
  await praha.getByRole('button', { name: 'Enter the price for Praha' }).click();
  await expect(praha.getByLabel('Currency')).toHaveValue('CZK');
});

test('a price that a night on the way puts aside is still there after a reload, and back without that ticket', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const wien = stays(page).getByRole('listitem', { name: /^Wien/ });
  await wien.getByRole('button', { name: 'Enter the price for Wien' }).click();
  await wien.getByLabel(/^Your part/).fill('321');
  await wien.getByRole('button', { name: 'Save' }).click();
  await expect(wien).toContainText('€321 your price');
  const there = page.getByRole('group', { name: /^Choose for .* → Wien$/ });
  await there.getByRole('button', { name: 'Choose a flight' }).click();
  await there.getByRole('button', { name: 'Enter by hand' }).click();
  await there.getByLabel('Leaves').fill('20:00');
  await there.getByLabel('Arrives', { exact: true }).fill('11:00');
  await there.getByRole('checkbox', { name: 'Arrives the next day' }).check();
  await there.getByRole('button', { name: 'Choose it' }).click();
  const loose = page.getByRole('list', { name: 'Prices for nights that are not in this plan' });
  await expect(loose).toContainText('€321');
  await expect(page.getByRole('status').filter({ hasText: 'No longer in the plan: housing in Wien' })).toBeVisible();
  await page.reload();
  await expect(loose).toContainText('€321');
  await there.getByRole('button', { name: 'Remove' }).click();
  await expect(wien).toContainText('€321 your price');
  await expect(loose).toHaveCount(0);
});

test('a trip keeps so many prices of housing, and says so', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  const id = await savedWith(user, [Alder.id, Birch.id]);
  const { cityNormalizedId: city } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: 'Wien' } });
  const others = Array.from({ length: MAX_STAYS - 1 }, (_, i) => ({ city, from: on(20 + i), to: on(21 + i), price: { amount: 10, currency: 'EUR' } }));
  await prisma.trip.update({ where: { id }, data: { stays: JSON.stringify([{ city, from: on(0), to: on(5), price: { amount: 200, currency: 'EUR' } }, ...others]) } });
  await page.goto(`/trips/${id}`);
  const [wien, praha] = [stays(page).getByRole('listitem', { name: /^Wien/ }), stays(page).getByRole('listitem', { name: /^Praha/ })];
  await praha.getByRole('button', { name: 'Enter the price for Praha' }).click();
  await praha.getByLabel(/^Your part/).fill('90');
  await praha.getByRole('button', { name: 'Save' }).click();
  await expect(praha.getByRole('alert')).toHaveText(`A trip keeps ${MAX_STAYS} prices of housing. Remove one that is for other nights first.`);
  await expect(praha).toContainText('at your usual €70 a night');
  await praha.getByRole('button', { name: 'Cancel' }).click();
  await wien.getByRole('button', { name: 'Change the price for Wien' }).click();
  await wien.getByLabel(/^Your part/).fill('250');
  const done = saved(page);
  await wien.getByRole('button', { name: 'Save' }).click();
  await expect(wien).toContainText('€250 your price');
  await done;
  expect(JSON.parse((await prisma.trip.findUniqueOrThrow({ where: { id } })).stays!)).toHaveLength(MAX_STAYS);
});

test('the money of the home country is offered, also to one who leaves from an airport abroad', async ({ page, user }) => {
  await setHome(user.id, { name: 'Stockholm, Sweden', lat: 59.3293, lon: 18.0686 });
  await setDepartures(user.id, [airport('CPH')!, airport('ARN')!]);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const wien = stays(page).getByRole('listitem', { name: /^Wien/ });
  await wien.getByRole('button', { name: 'Enter the price for Wien' }).click();
  await expect(wien.getByLabel('Currency').locator('> option')).toHaveText(['EUR, Euro', 'USD, US Dollar', 'GBP, British Pound', 'SEK, Swedish Krona']);
});

test('what is entered before the trip is saved is not shown to the next user of the same tab', async ({ page, context, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const wien = stays(page).getByRole('listitem', { name: /^Wien/ });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await wien.getByRole('button', { name: 'Enter the price for Wien' }).click();
  await wien.getByLabel(/^Your part/).fill('123');
  await wien.getByRole('button', { name: 'Save' }).click();
  await expect(wien).toContainText('€123 your price');
  const next = await createUser(test.info().parallelIndex);
  const { id: artistId } = await prisma.artist.findFirstOrThrow({ where: { name: Alder.name } });
  await prisma.userArtist.create({ data: { userId: next.id, artistId, playcount: 100, createdAt: 0, updatedAt: 0 } });
  await context.clearCookies();
  await signIn(context, next);
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await expect(wien).toContainText('at your usual €70 a night');
});

test('another currency goes from the list into one’s own, and from the settings', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const wien = stays(page).getByRole('listitem', { name: /^Wien/ });
  await wien.getByRole('button', { name: 'Enter the price for Wien' }).click();
  const currency = wien.getByLabel('Currency');
  await expect(currency.locator('> option')).toHaveText(['EUR, Euro', 'USD, US Dollar', 'GBP, British Pound']);
  let done = added(page);
  await currency.selectOption('GEL');
  await expect(currency.locator('> option')).toHaveText(['EUR, Euro', 'USD, US Dollar', 'GBP, British Pound', 'GEL, Georgian Lari']);
  await done;
  await wien.getByLabel(/^Your part/).fill('500');
  await wien.getByRole('button', { name: 'Save' }).click();
  await expect(wien).toContainText(/GEL\s500 \(~€200\) your price/);
  await page.reload();
  await expect(wien).toContainText(/GEL\s500 \(~€200\) your price/);
  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(page).toHaveURL(/\/trips\/\d+$/);
  await expect(wien).toContainText(/GEL\s500 \(~€200\) your price/);

  await page.goto('/settings#trips');
  const own = region(page, 'Trips').getByRole('list', { name: 'Your currencies' });
  await expect(own.getByRole('listitem')).toHaveText(['Georgian Lari, GEL']);
  await region(page, 'Trips').getByLabel('Your currencies').and(page.getByRole('combobox')).selectOption('PLN');
  await expect(own.getByRole('listitem')).toHaveText(['Georgian Lari, GEL', 'Polish Zloty, PLN']);
  await fine(page);
  await own.getByRole('button', { name: 'Remove Georgian Lari' }).click();
  await expect(own.getByRole('listitem')).toHaveText(['Polish Zloty, PLN']);
  await expect(region(page, 'Trips')).toContainText('Georgian Lari removed.');
});

test('a currency that can’t be added is said to be for this price only', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  let answer = () => {};
  const waits = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/settings/currencies', async (route) => { await waits; await route.fulfill({ status: 500, json: {} }); });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const wien = stays(page).getByRole('listitem', { name: /^Wien/ });
  await wien.getByRole('button', { name: 'Enter the price for Wien' }).click();
  await wien.getByLabel('Currency').selectOption('PLN');
  await wien.getByLabel(/^Your part/).fill('400');
  await wien.getByRole('button', { name: 'Save' }).click();
  await expect(wien).toContainText(/PLN\s400 \(~€100\) your price/);
  answer(); // the form is closed by now
  await expect(said(page)).toContainText('Polish Zloty could not be added to your currencies. You can still use it for this trip.');
  await fine(page);
  await said(page).getByRole('button', { name: 'Close' }).click();
  await expect(said(page).getByRole('button', { name: 'Undo' })).toBeVisible();
});

test('without a rate the price is shown, and the sum says that it is an estimate', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4, ticket: '90000 MNT' } });
  const id = await savedWith(user, [Alder.id]);
  const { cityNormalizedId } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: 'Wien' } });
  await prisma.trip.update({ where: { id }, data: { stays: JSON.stringify([{ city: cityNormalizedId, from: on(0), to: on(8), price: { amount: 900, currency: 'MNT' } }]) } });
  await page.goto(`/trips/${id}`);
  await expect(stays(page).getByRole('listitem', { name: /^Wien/ })).toContainText(/MNT\s900 your price/);
  await expect(costs(page)).toContainText(/Estimated in the sum, though you entered MNT\s900: we have no exchange rate for it yet\./);
  await expect(costs(page)).toContainText('Housing is your usual €70 a night.');
  await expect(costs(page)).toContainText(/Not in the sum: the ticket for .* in Wien \(.*90,000.*\)\. We have no exchange rate for MNT\./);
  await expect(costs(page).getByText('Concert tickets')).toHaveCount(0);
});
