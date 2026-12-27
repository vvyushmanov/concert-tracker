/** What a plan says that one would else find out too late (#407). */
import type { Page } from '@playwright/test';
import { concertDayKey } from '../lib/concertDates';
import { setVisas } from '../lib/trips/visaSettings';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';
import { on, savedWith, shows, span } from './trip-shows';

const dayRow = (page: Page, n: number) => page.getByRole('list', { name: 'Day by day' }).locator('> li').nth(n);
const costs = (page: Page) => page.getByRole('region', { name: 'What it costs' });
const said = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Close' }) });
const cityKey = async (originalCity: string) => (await prisma.cityMapping.findFirstOrThrow({ where: { originalCity } })).cityNormalizedId;
const flight = (start: number | 'home', end: number | 'home', day: number, more: object) =>
  ({ start, end, day: on(day), leaves: '12:00', arrives: '16:00', nights: 0, minutes: 240, changes: 0, lines: ['TP 1274'], ...more });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
};

test('a flight to an airport far from the city is too late, though it lands in the afternoon', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Praha', day: 0 } });
  const id = await savedWith(user, [Alder.id]);
  const city = await cityKey('Praha');
  const store = (code: string) => prisma.trip.update({ where: { id }, data: { tickets: JSON.stringify([{ by: 'air', legs: [flight('home', city, 0, { from: 'LIS', to: code, arrives: '16:30' })], euros: 90, name: null, link: null }]) } });
  await store('LNZ');
  await page.goto(`/trips/${id}`);
  await expect(dayRow(page, 0)).toContainText('Lands at 16:30, 205 km from the city: too late for the concert');
  await store('lnz'); // as one may enter it by hand
  await page.reload();
  await expect(dayRow(page, 0)).toContainText('Lands at 16:30, 205 km from the city: too late for the concert');
  await store('PRG');
  await page.reload();
  await expect(dayRow(page, 0)).toContainText('LIS → PRG');
  await expect(dayRow(page, 0)).not.toContainText('too late');
});

test('a change says which ticket and which bed have no place any more, and the costs what was spent on them', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4, ticket: '30 EUR' } });
  const [id, city] = [await savedWith(user, [Alder.id]), await cityKey('Wien')];
  await prisma.trip.update({ where: { id }, data: {
    tickets: JSON.stringify([{ by: 'air', legs: [flight('home', city, 0, { from: 'LIS', to: 'VIE' })], euros: 90, name: null, link: null }]),
    stays: JSON.stringify([{ city, from: on(0), to: on(8), price: { amount: 400, currency: 'EUR' } }]),
  } });
  await page.goto(`/trips/${id}`);
  await expect(costs(page)).not.toContainText('Not in the sum');
  await page.getByRole('button', { name: 'Leave a day later' }).click();
  await expect(said(page)).toContainText(`${span(1, 8)}. No longer in the plan: Flight TP 1274 and housing in Wien`);
  await expect(costs(page)).toContainText('Not in the sum: €90 and €400 for what this plan has no place for any more.');
  await fine(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(costs(page)).not.toContainText('Not in the sum');
});

test('what is paid for stays when a concert that was put off takes the place of the one taken out', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 4 } });
  const [id, city] = [await savedWith(user, [Alder.id, Birch.id]), await cityKey('Wien')];
  await prisma.trip.update({ where: { id }, data: { tickets: JSON.stringify([{ by: 'air', legs: [flight('home', city, 0, { from: 'LIS', to: 'VIE' })], euros: 90, name: null, link: null }]) } });
  await page.goto(`/trips/${id}`);
  await page.getByRole('button', { name: `Take out ${Alder.name}` }).click();
  await expect(page.getByRole('button', { name: `Take out ${Birch.name}` })).toBeVisible();
  await expect(said(page)).toContainText(`${Alder.name} taken out`);
  await expect(said(page)).not.toContainText('No longer in the plan');
  await expect(dayRow(page, 0)).toContainText('Chosen');
});

test('tickets without a price are said wherever the sum is', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4, ticket: '30 EUR' }, Birch: { city: 'Wien', day: 6 } });
  const sum = /~€[\d,]+ \+ 1 ticket(?!s)/;
  await page.goto(`/concerts/${Alder.id}`);
  const card = page.getByRole('region', { name: 'Make it a trip' });
  await expect(card).toContainText(sum);
  await expect(card).toContainText('the tickets with a known price, for one person');
  await card.getByRole('link', { name: 'Plan a trip' }).click();
  await expect(page.getByRole('group', { name: 'How long' }).getByRole('button', { name: /^One week/ })).toContainText(sum);
  await expect(page.getByRole('group', { name: 'How long' }).getByRole('button', { name: /^Short/ })).toContainText(/~€[\d,]+ ·/);
  await fine(page);
  await savedWith(user, [Alder.id, Birch.id]);
  await page.goto('/trips');
  await expect(page.getByRole('list', { name: 'Trips to come' })).toContainText(sum);
});

test('another trip on these days is named, but not the trip itself', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 9 } }); // there on the day the other one is back
  const name = 'Danube'.repeat(16);
  const id = await savedWith(user, [Alder.id], { name });
  const other = page.getByText('You have another trip on these days');
  await page.goto(`/trips/${id}`);
  await expect(dayRow(page, 4)).toContainText(Alder.name);
  await expect(other).toHaveCount(0);
  await page.goto(`/trips/plan?must=${Birch.id}`);
  await expect(other).toHaveText(`You have another trip on these days: ${name} (${span(0, 8)}).`);
  await fine(page);
  await other.getByRole('link', { name }).click();
  await expect(page).toHaveURL(new RegExp(`/trips/${id}$`));
});

async function toWien(user: Account) {
  await prisma.userSetting.updateMany({ where: { userId: user.id, key: 'HOME_CITY' }, data: { value: JSON.stringify({ name: 'Istanbul, Turkey', lat: 41.0082, lon: 28.9784 }) } });
  await setVisas(user.id, { passport: 'tr', own: {} });
  return shows(user, { Alder: { city: 'Wien', day: 4, favorite: true } });
}

test('on a phone a visa is said above the days', async ({ page, user }, { project }) => {
  const { Alder } = await toWien(user);
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const tags = page.getByText(/^Visa: apply by /);
  await expect(tags.filter({ visible: true })).toHaveCount(project.name === 'phone' ? 2 : 1);
  if (project.name !== 'phone') return;
  const [tag, leave] = [await tags.first().boundingBox(), await page.getByRole('group', { name: 'Leave' }).boundingBox()];
  expect(tag!.y).toBeLessThan(leave!.y);
  await fine(page);
  await page.getByRole('link', { name: 'More', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Visas' })).toBeInViewport();
});

test('a plan of a good week speaks of versions only once there are some', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.goto(`/trips/plan?out=${concertDayKey(on(0))}&back=${concertDayKey(on(8))}&with=${Alder.id}`);
  await expect(page.getByText('then there are other versions of the trip around it')).toBeVisible();
  await expect(page.getByText('the versions above')).toHaveCount(0);
  await page.getByRole('button', { name: `Must see ${Alder.name}, Wien` }).click();
  await expect(page.getByText('the versions above are built around it')).toBeVisible();
});
