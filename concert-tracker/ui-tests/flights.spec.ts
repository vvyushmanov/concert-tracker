import type { Locator, Page } from '@playwright/test';
import { concertId, expect, opener, panel, prisma, row, test } from './fixtures';

const search = (scope: Locator) => scope.getByRole('link', { name: /Aviasales/ });
const flight = (page: Page) => panel(page).getByRole('definition').filter({ hasText: /round trip|No flights/ });
/** `LIS2301VIE25011`: there, back, one person. */
const SEARCH = /^https:\/\/www\.aviasales\.com\/search\/LIS\d{4}[A-Z]{3}\d{4}1$/;

test('a price in the list opens Aviasales and not the concert', async ({ page, isMobile }) => {
  test.skip(isMobile, 'on a phone the price is not a link: a finger that means the concert would hit it');
  await page.goto('/');
  const concert = row(page, 'Ashen Meridian', 'Wien');
  await expect(search(concert)).toHaveText(/^€146/);
  const popup = page.waitForEvent('popup');
  await search(concert).click();
  await (await popup).waitForURL(SEARCH);
  await expect(panel(page)).toBeHidden();
  await expect(page).toHaveURL('/');
});

test('on a phone the list has prices but no links', async ({ page, isMobile }) => {
  test.skip(!isMobile);
  await page.goto('/');
  const concert = row(page, 'Ashen Meridian', 'Wien');
  await expect(concert.getByText('€146').filter({ visible: true })).toHaveCount(1);
  await expect(search(concert).filter({ visible: true })).toHaveCount(0);
});

test('the kinds of price: on sale, seen lately, other days, an estimate', async ({ page }) => {
  await page.goto('/');
  const shows = (artist: string, city: string, text: RegExp) =>
    expect(row(page, artist, city).getByText(text).filter({ visible: true }), `${artist}, ${city}`).toHaveCount(1);
  await shows('Glass Cathedral', 'İstanbul', /^€231/);
  await shows('Ashen Meridian', 'Berlin', /^~€141/);
  await shows('Ashen Meridian', 'Hamburg', /^~€152/); // and not the €289 on sale (#117)
  await shows('Ashen Meridian', 'Köln', /^from €87/);
  await shows('Saint Voltage', 'Toulouse', /^~\d\.\d h$/);
});

test('the panel tells the whole flight', async ({ page }) => {
  await page.goto(`/?concert=${await concertId('Ashen Meridian', 'Wien')}`);
  await expect(flight(page)).toContainText('€146, search on Aviasales round trip');
  await expect(flight(page)).toContainText(/Lisbon \(LIS\) – Vienna \(VIE\) · Example Air/);
  await expect(flight(page)).toContainText('3.8 h there, 4.2 h back, non-stop');
  const popup = page.waitForEvent('popup');
  await search(flight(page)).last().click();
  await (await popup).waitForURL(SEARCH);
});

test('the panel says when nothing is on sale', async ({ page }) => {
  await page.goto(`/?concert=${await concertId('Ashen Meridian', 'Köln')}`);
  await expect(flight(page)).toContainText("No flights found for the concert's days");
  await expect(flight(page)).toContainText('Other days: €87');
  await page.goto(`/?concert=${await concertId('Saint Voltage', 'Toulouse')}`);
  await expect(flight(page)).toContainText("No flights found for the concert's days");
  await expect(flight(page)).not.toContainText('Other days');
});

test('“Closer to home” goes by the flight, and by the distance where none is known', async ({ page }) => {
  // Up to 4 h. Wien is 4.0 h by the distance, and 4.2 h with its flight.
  await page.goto('/?lens=near');
  await expect(row(page, 'Ashen Meridian', 'Hamburg')).toBeVisible();
  await expect(row(page, 'Saint Voltage', 'Toulouse')).toBeVisible();
  await expect(row(page, 'Ashen Meridian', 'Wien')).toHaveCount(0);

  await page.goto('/settings');
  await page.getByLabel('means a flight of up to').selectOption('5');
  await expect(page.getByText('Saved.')).toBeVisible();
  // İstanbul is 5.4 h by the distance, and 4.9 h with its flight. Warszawa is 4.7 h, and 17 h with two stops.
  await page.goto('/?lens=near');
  await expect(row(page, 'Ashen Meridian', 'Wien')).toBeVisible();
  await expect(row(page, 'Glass Cathedral', 'İstanbul')).toBeVisible();
  await expect(row(page, 'Ashen Meridian', 'Warszawa')).toHaveCount(0);
});

test('“Closer to home” counts the ride where it is quicker than the flight', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  const set = (key: string, value: string) => prisma.userSetting.upsert({
    where: { userId_key: { userId: user.id, key } },
    update: { value },
    create: { userId: user.id, key, value, valueType: 'json', createdAt: now, updatedAt: now },
  });
  // The seed has flights from Lisbon only. Warszawa: 17 h with two stops, ~7.5 h by train from Praha.
  await set('HOME_CITY', JSON.stringify({ name: 'Prague, Czechia', lat: 50.0755, lon: 14.4378 }));
  await set('DEPARTURE_AIRPORTS', '["LIS"]');
  await set('NEAR_HOURS', '8');
  await page.goto('/?lens=near');
  await expect(page.getByText('up to 8 h by plane or train from Prague').filter({ visible: true }).first()).toBeVisible();
  await expect(row(page, 'Ashen Meridian', 'Warszawa')).toContainText('17 h');
  await set('NEAR_HOURS', '6');
  await page.goto('/?lens=near');
  await expect(row(page, 'Ashen Meridian', 'Wien')).toBeVisible();
  await expect(row(page, 'Ashen Meridian', 'Warszawa')).toHaveCount(0);
});

test('the airports you fly from', async ({ page }) => {
  await page.goto('/settings');
  const airports = page.getByRole('list', { name: 'Departure airports' });
  await expect(airports.getByRole('listitem')).toHaveText(['Lisbon (LIS)', 'Faro (FAO)']);
  await page.getByLabel('Add an airport').fill('porto');
  await page.getByRole('list', { name: 'Airports found' }).getByRole('button', { name: /OPO/ }).click();
  await expect(airports.getByRole('listitem')).toHaveCount(3);
  await airports.getByRole('button', { name: 'Remove Lisbon (LIS)' }).click();
  await expect(airports.getByRole('listitem')).toHaveText(['Faro (FAO)', 'Porto (OPO)']);
  await page.reload();
  await expect(airports.getByRole('listitem')).toHaveText(['Faro (FAO)', 'Porto (OPO)']);
  // The stored flights are from Lisbon: none from here.
  await page.goto('/');
  await expect(opener(row(page, 'Ashen Meridian', 'Wien'))).toBeVisible();
  await expect(row(page, 'Ashen Meridian', 'Wien')).not.toContainText('€146');
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Use the suggested airports' }).click();
  await expect(airports.getByRole('listitem')).toHaveText(['Lisbon (LIS)', 'Faro (FAO)']);
});
