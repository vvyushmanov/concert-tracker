/** Where to stay on a trip, and prices in the currency they were paid in (#391). The seed has the rates: a euro is GEL 2.50 and CZK 25. */
import type { Page } from '@playwright/test';
import { expect, noSeriousProblems, sideways, test, prisma } from './fixtures';
import { on, savedWith, shows } from './trip-shows';
import { concertDayKey } from '../lib/concertDates';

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
  done = saved(page);
  await praha.getByRole('button', { name: 'Remove the price for Praha' }).click();
  await expect(praha).toContainText('at your usual €70 a night');
  await done;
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

test('without a rate the price is shown, and the sum says that it is an estimate', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await savedWith(user, [Alder.id]);
  const { cityNormalizedId } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: 'Wien' } });
  await prisma.trip.update({ where: { id }, data: { stays: JSON.stringify([{ city: cityNormalizedId, from: on(0), to: on(8), price: { amount: 900, currency: 'MNT' } }]) } });
  await page.goto(`/trips/${id}`);
  await expect(stays(page).getByRole('listitem', { name: /^Wien/ })).toContainText(/MNT\s900 your price/);
  await expect(costs(page)).toContainText(/Estimated in the sum, though you entered MNT\s900: we have no exchange rate for it yet\./);
  await expect(costs(page)).toContainText('Housing is your usual €70 a night.');
});
