/** Trains and buses out of the timetables in a plan (#222). Nobody is asked here: what is known is in the table already. */
import type { Page } from '@playwright/test';
import { retryWrite } from '../lib/retryWrite';
import { setHome } from '../lib/homeCity';
import type { Connection, Part, Times } from '../lib/trips/timetable';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
import { on, shows } from './trip-shows';

/** Its nth day: they all begin on a Saturday. */
const dayRow = (page: Page, n: number) => page.getByRole('list', { name: 'Day by day' }).locator('> li').nth(n);
const round = (n: number) => Number(n.toFixed(2));
const place = async (city: string) => {
  const c = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: city }, orderBy: { id: 'asc' } });
  return `${round(c.latitude!)},${round(c.longitude!)}`;
};
const conn = (leaves: string, arrives: string, minutes: number, line: string, more: Partial<Connection> = {}): Connection =>
  ({ leaves, arrives, nights: 0, minutes, door: minutes + 40, changes: 0, from: 'Wien Hbf', to: 'Praha hl.n.', lines: [line], ...more });
/** The table is everybody's, so each test has weeks of its own; the computer's and the phone's write the same. */
async function known(fromAt: string, toAt: string, day: number, part: Part, connections: Times) {
  const row = { fromAt, toAt, day: on(day), part };
  const data = { connections: JSON.stringify(connections), askedAt: Math.floor(Date.now() / 1000) };
  await retryWrite(() => prisma.rideTimes.upsert({ where: { fromAt_toAt_day_part: row }, update: data, create: { ...row, ...data } }));
}
const source = (page: Page) => page.getByRole('link', { name: 'Transitous' });

test('real trains between the cities, with the others and where they come from', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 74 }, Birch: { city: 'Praha', day: 76 } });
  await known(await place('Wien'), await place('Praha'), 75, 'evening', [conn('17:30', '21:50', 260, 'FlixBus 903', { changes: 1 }), conn('18:10', '22:23', 253, 'RJX 52'), conn('21:00', '00:55', 235, 'FlixBus N460', { nights: 1 })]);
  await page.goto(`/trips/plan?must=${Alder.id}`);

  const ride = dayRow(page, 5);
  await expect(ride).toContainText(/Wien → Praha18:10 – 22:23 · 4\.2 h, direct · ~€39RJX 52: Wien Hbf → Praha hl\.n\./);
  await expect(ride).not.toContainText('Estimated');
  await expect(ride.getByText('FlixBus N460')).toBeHidden();
  await ride.getByText('2 others after work').click();
  await expect(ride).toContainText('21:00 – 00:55 the next day · 3.9 h, direct');
  await expect(ride).toContainText('17:30 – 21:50 · 4.3 h, 1 change');
  await expect(source(page)).toHaveAttribute('href', 'https://transitous.org/sources/');
  await expect(page.getByRole('link', { name: 'OpenStreetMap' })).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);

  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(page).toHaveURL(/\/trips\/\d+$/);
  await expect(ride).toContainText('18:10 – 22:23');
});

test('the way from home and back by land', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 95 } });
  await setHome(user.id, { name: 'Bratislava, Slovakia', lat: 48.151234, lon: 17.112345 });
  const wien = await place('Wien');
  await known('48.15,17.11', wien, 91, 'day', [conn('08:15', '09:20', 65, 'REX 2505', { from: 'Bratislava hl.st.', to: 'Wien Hbf' })]);
  await known(wien, '48.15,17.11', 99, 'day', [conn('10:16', '11:22', 66, 'REX 2512', { to: 'Bratislava hl.st.' })]);
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await expect(page.getByRole('button', { name: /^One week/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(dayRow(page, 0)).toContainText(/Bratislava → Wien08:15 – 09:20 · 1\.1 h, direct · ~€\d+REX 2505: Bratislava hl\.st\. → Wien Hbf/);
  await expect(dayRow(page, 8)).toContainText(/Wien → Bratislava10:16 – 11:22 · 1\.1 h, direct/);
});

test('a ride that takes longer than the user wants is marked, and the plan goes on without one of the two', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 81 }, Birch: { city: 'Praha', day: 83 } });
  await known(await place('Wien'), await place('Praha'), 82, 'evening', [conn('17:05', '23:35', 390, 'Bus 7')]);
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const ride = dayRow(page, 5);
  await expect(ride).toContainText('6.5 h from Wien to Praha, over your 6 h');
  await expect(ride.getByRole('button', { name: `Go without ${Alder.name}` })).toBeVisible();
  await noSeriousProblems(page);
  await ride.getByRole('button', { name: `Go without ${Birch.name}` }).click();
  await expect(page.getByText('Wien → Praha')).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Take out ${Birch.name}` })).toHaveCount(0);
  await expect(source(page)).toHaveCount(0);
});

test('without an answer the estimate stays and says so', async ({ page, user, allowErrors }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 88 }, Birch: { city: 'Praha', day: 90 }, Cedar: { city: 'Berlin', day: 91 } });
  await known(await place('Praha'), await place('Berlin'), 91, 'day', []);
  allowErrors(/500/);
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/trips/rides?**part=evening', async (route) => { await held; await route.fulfill({ status: 500, body: '' }); });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const ride = dayRow(page, 5);
  await expect(ride).toContainText('~3.8 h by train or bus, after work · ~€39');
  await expect(ride).not.toContainText('Estimated');
  answer();
  await expect(ride).toContainText('Estimated from the distance');
  await expect(dayRow(page, 7)).toContainText('No train or bus in the timetables we know: estimated from the distance');
  await expect(source(page)).toHaveCount(0);
});

test('a day whose timetables aren’t out yet says so', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 102 }, Birch: { city: 'Praha', day: 104 } });
  await known(await place('Wien'), await place('Praha'), 103, 'evening', 'later');
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await expect(dayRow(page, 5)).toContainText('~3.8 h by train or bus, after work · ~€39');
  await expect(dayRow(page, 5)).toContainText('The timetables of this day aren’t out yet: estimated from the distance');
});

test('after work to a concert near home is in time', async ({ page, user }) => {
  // Wednesday: two hours at most, and the user leaves on that day
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 109 } });
  await setHome(user.id, { name: 'Bratislava, Slovakia', lat: 48.151234, lon: 17.112345 });
  await known('48.15,17.11', await place('Wien'), 109, 'evening', [conn('17:16', '18:22', 66, 'REX 2541', { from: 'Bratislava hl.st.', to: 'Wien Hbf' })]);
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await page.getByRole('button', { name: /^Short/ }).click();
  await expect(dayRow(page, 0)).toContainText('17:16 – 18:22 · 1.1 h, direct');
  await expect(dayRow(page, 0)).not.toContainText('too late');
});

test('before work the train that is short enough is shown, not the one that is easier', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 60 }, Birch: { city: 'Brno', day: 61 } });
  await known(await place('Wien'), await place('Brno'), 61, 'early', [conn('06:00', '08:36', 156, 'R 1', { door: 160 }), conn('06:30', '08:48', 138, 'R 2', { door: 150, changes: 1 })]);
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const ride = dayRow(page, 5);
  await expect(ride).toContainText(/Wien → Brno06:30 – 08:48 · 2\.3 h, 1 change/);
  await expect(ride.getByText('1 other early, before work')).toBeVisible();
  await expect(ride).not.toContainText('on a work day');
  await expect(ride.getByRole('button', { name: /^Go without/ })).toHaveCount(0);
});
