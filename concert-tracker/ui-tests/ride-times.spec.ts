/** Trains and buses out of the timetables in a plan (#222). Nobody is asked here: what is known is in the table already. */
import type { Page } from '@playwright/test';
import { concertDayKey, serverToday } from '../lib/concertDates';
import { setHome } from '../lib/homeCity';
import { similarDay } from '../lib/trips/timetable';
import { dayText } from '../lib/trips/view';
import { expect, noSeriousProblems, sideways, test } from './fixtures';
import { conn, DAY, known, on, place, SAT, shows } from './trip-shows';

/** Its nth day: they all begin on a Saturday. */
const dayRow = (page: Page, n: number) => page.getByRole('list', { name: 'Day by day' }).locator('> li').nth(n);
const source = (page: Page) => page.getByRole('link', { name: 'Transitous' });

test('real trains between the cities, with the others and where they come from', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 74 }, Birch: { city: 'Praha', day: 76 } });
  await known(await place('Wien'), await place('Praha'), 75, 'evening', [conn('17:30', '21:50', 260, 'FlixBus 903', { changes: 1 }), conn('18:10', '22:23', 253, 'RJX 52'), conn('21:00', '00:55', 235, 'FlixBus N460', { nights: 1 })]);
  await page.goto(`/trips/plan?must=${Alder.id}`);

  const ride = dayRow(page, 5);
  await expect(ride).toContainText(/Wien → Praha18:10 – 22:23 · 4\.2 h, direct · ~€39RJX 52: Wien Hbf → Praha hl\.n\./);
  await expect(ride).not.toContainText('Estimated');
  await expect(ride).toContainText('Praha hl.n. · 2 others');
  await expect(ride.getByText('FlixBus N460')).toBeHidden();
  await ride.getByRole('button', { name: 'Choose a train or bus' }).click();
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
  const like = similarDay(on(99), serverToday())!;
  await known('48.15,17.11', wien, 91, 'day', [conn('08:15', '09:20', 65, 'REX 2505', { from: 'Bratislava hl.st.', to: 'Wien Hbf' })]);
  await known(wien, '48.15,17.11', 99, 'day', 'later');
  await known(wien, '48.15,17.11', (like - SAT) / DAY, 'day', [conn('10:16', '11:22', 66, 'REX 2512', { to: 'Bratislava hl.st.' })]);
  await page.goto(`/trips/plan?must=${Alder.id}&len=week`);
  await expect(page.getByRole('button', { name: /^One week/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(dayRow(page, 0)).toContainText(/Bratislava → Wien08:15 – 09:20 · 1\.1 h, direct · ~€\d+REX 2505: Bratislava hl\.st\. → Wien Hbf/);
  const back = dayRow(page, 8);
  await expect(back).toContainText(/Wien → Bratislava10:16 – 11:22 · 1\.1 h, direct/);
  await expect(back).toContainText(`As on ${dayText(like)}: the timetables of this day aren’t out yet`);
  await back.getByRole('button', { name: 'Choose a train or bus' }).click();
  await expect(back).toContainText(`These leave on ${dayText(like)}.`);
  await back.getByRole('button', { name: 'Choose REX 2512 at 10:16' }).click();
  await expect(back).toContainText(`Its times are those of ${dayText(like)}: look again before you buy`);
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

test('until they are out, the trains of a similar day are shown, and one of them can be chosen', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Berlin', day: 116 }, Birch: { city: 'Praha', day: 118 } });
  const like = similarDay(on(117), serverToday())!;
  const [berlin, praha] = [await place('Berlin'), await place('Praha')];
  await known(berlin, praha, 117, 'evening', 'later');
  await known(berlin, praha, (like - SAT) / DAY, 'evening', [conn('17:16', '21:24', 248, 'EC 179', { from: 'Berlin Hbf' }), conn('18:00', '22:35', 275, 'FlixBus 176', { from: 'Berlin ZOB' })]);
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const ride = dayRow(page, 5);
  await expect(ride).toContainText(/Berlin → Praha17:16 – 21:24 · 4\.1 h, direct/);
  await expect(ride).toContainText(`As on ${dayText(like)}: the timetables of this day aren’t out yet`);
  await expect(source(page)).toBeVisible();
  await ride.getByRole('button', { name: 'Choose a train or bus' }).click();
  await expect(ride).toContainText(`These leave on ${dayText(like)}. Your day should be much the same.`);
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
  await ride.getByRole('button', { name: 'Choose EC 179 at 17:16' }).click();
  const again = ride.getByText(/: look again before you buy$/);
  await expect(again).toHaveText(`Its times are those of ${dayText(like)}: look again before you buy`);
  await ride.getByRole('button', { name: 'Add its price' }).click();
  await ride.getByRole('form', { name: 'Enter by hand' }).getByLabel('Price', { exact: true }).fill('29');
  await ride.getByRole('form', { name: 'Enter by hand' }).getByRole('button', { name: 'Save' }).click();
  await expect(ride).toContainText('€29');
  // It is still one of another day, until it is given other times
  await expect(again).toBeVisible();
  await ride.getByRole('button', { name: 'Edit' }).click();
  await ride.getByRole('form', { name: 'Enter by hand' }).getByLabel('Leaves').fill('17:20');
  await ride.getByRole('form', { name: 'Enter by hand' }).getByRole('button', { name: 'Save' }).click();
  await expect(ride).toContainText('17:20 – 21:24');
  await expect(again).toHaveCount(0);
});

test('a train of a similar day is looked for again once the timetables are out', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Berlin', day: 123 }, Birch: { city: 'Praha', day: 125 } });
  const like = similarDay(on(124), serverToday())!;
  // Not out of the table: both screens would change the same row
  const answer = (times: object) => page.route('**/api/trips/rides?**part=evening', (route) => route.fulfill({ json: times }));
  const train = conn('17:16', '21:24', 248, 'EC 179', { from: 'Berlin Hbf' });
  await answer({ connections: 'later', similar: { day: concertDayKey(like), connections: [train] } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(page).toHaveURL(/\/trips\/\d+$/);
  const ride = dayRow(page, 5);
  await ride.getByRole('button', { name: 'Choose a train or bus' }).click();
  const kept = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await ride.getByRole('button', { name: 'Choose EC 179 at 17:16' }).click();
  await kept;
  const again = ride.getByText(/: look again before you buy$/);
  await expect(again).toHaveText(`Its times are those of ${dayText(like)}: look again before you buy`);

  // On its own day it arrives a day later: that is another one
  await answer({ connections: [{ ...train, nights: 1 }], similar: null });
  await page.reload();
  await expect(ride).toContainText('Chosen');
  await expect(again).toHaveText('We don’t find it in the timetables of this day: look again before you buy');
  await noSeriousProblems(page);

  await answer({ connections: [train], similar: null });
  await page.reload();
  // The timetables are there
  await expect(page.getByRole('link', { name: 'Transitous' })).toBeVisible();
  await expect(ride).toContainText('Chosen');
  await expect(again).toHaveCount(0);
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
  await expect(ride).toContainText('· 1 other');
  await expect(ride).not.toContainText('on a work day');
  await expect(ride.getByRole('button', { name: /^Go without/ })).toHaveCount(0);
});
