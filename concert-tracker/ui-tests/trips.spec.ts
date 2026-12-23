/**
 * A trip around a concert (#216). Weekdays decide what fits, so each test makes concerts of its own
 * on fixed ones, far from the seed's, of artists only its user follows. Home is Lisbon.
 */
import type { Page } from '@playwright/test';
import { concertDay, concertDayKey, serverToday } from '../lib/concertDates';
import { daysText, dayText } from '../lib/trips/view';
import { expect, noSeriousProblems, panel, prisma, sideways, test, type Account } from './fixtures';

const DAY = 86_400;
/** The first Saturday after 240 days: nothing of the seed is near. */
const SAT = (() => {
  let day = serverToday() + 240 * DAY;
  while (concertDay(day).getDay() !== 6) day += DAY;
  return day;
})();
/** Days after that Saturday: 0 is the Saturday, 4 the Wednesday. */
const on = (n: number) => SAT + n * DAY;

interface Show {
  city: string;
  /** Days after SAT. */
  day: number;
  days?: number;
  ticket?: string;
  favorite?: boolean;
  plays?: number;
}
/** One concert each, of an artist by the key's name: `{ Alder: { … } }` → "ui-1-2-3 Alder". */
async function shows<K extends string>(user: Account, list: Record<K, Show>) {
  const at = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: at, updatedAt: at };
  const made = {} as Record<K, { id: number; name: string }>;
  for (const [key, s] of Object.entries(list) as [K, Show][]) {
    const name = `${user.username} ${key}`;
    const { id: cityMappingId, countryId } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: s.city } });
    const artist = await prisma.artist.create({ data: { name, mbidCheckedAt: at, spotifyCheckedAt: at, imageCheckedAt: at, ...stamps } });
    await prisma.userArtist.create({ data: { userId: user.id, artistId: artist.id, playcount: s.plays ?? 100, favorite: s.favorite ?? false, ...stamps } });
    const { id } = await prisma.concert.create({ data: {
      eventName: name, eventUrl: `https://example.org/${encodeURIComponent(name)}`, dateStart: on(s.day), dateEnd: on(s.day + (s.days ?? 1) - 1), venue: 'A Hall', cityMappingId, countryId,
      performers: JSON.stringify([name]), ticketLinks: JSON.stringify(s.ticket ? [{ vendor: 'Shop', price: s.ticket, url: 'https://example.org/ticket' }] : []), ...stamps,
      artists: { create: { artistId: artist.id, isPrimary: true, createdAt: at } },
    } });
    made[key] = { id, name };
  }
  return made;
}

const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
  const wide = await page.getByRole('list', { name: 'Day by day' }).locator('> li').evaluateAll((rows) =>
    rows.filter((r) => [...r.querySelectorAll('button')].some((b) => b.getBoundingClientRect().right > r.getBoundingClientRect().right - 11)).map((r) => r.textContent));
  expect(wide, 'days whose buttons stick out').toEqual([]);
};
const dayRow = (page: Page, n: number) => page.getByRole('list', { name: 'Day by day' }).locator('> li').nth(n);
const version = (page: Page, name: string) => page.getByRole('group', { name: 'How long' }).getByRole('button', { name: new RegExp(`^${name}`) });
const span = (out: number, back: number) => daysText({ out: on(out), back: on(back) });

for (const [where, open] of [['the panel', (id: number) => `/?concert=${id}`], ['the page', (id: number) => `/concerts/${id}`]] as const) {
  test(`${where} of a concert: what else fits, and the way to the plan`, async ({ page, user }) => {
    const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Berlin', day: 7 } });
    await page.goto(open(Alder.id));
    const card = page.getByRole('region', { name: 'Make it a trip' });
    await expect(card.getByText(`2 more of your concerts fit into ${span(0, 8)}: ${user.username} Birch in Praha, ${user.username} Cedar in Berlin.`)).toBeVisible();
    await expect(card.getByRole('img', { name: `concerts on ${dayText(on(4))}, ${dayText(on(6))} and ${dayText(on(7))}` })).toBeVisible();
    await expect(card.getByText(/^~€[\d,]+$/)).toBeVisible();
    await fine(page);
    await card.getByRole('link', { name: 'Plan a trip' }).click();
    await expect(page.getByRole('heading', { level: 1, name: `Trip around ${Alder.name}` })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/trips/plan\\?must=${Alder.id}$`));
    await page.goBack();
    await expect(card).toBeVisible();
  });
}

test('the plan: versions, days, costs and searches', async ({ page, user }) => {
  const { Thunderlings: Alder, Birch, Cedar } = await shows(user, {
    Thunderlings: { city: 'Wien', day: 4, ticket: '30.50 EUR', favorite: true }, Birch: { city: 'Praha', day: 6, ticket: '900 CZK' }, Cedar: { city: 'Berlin', day: 7 },
  });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await expect(version(page, 'One week')).toHaveAttribute('aria-pressed', 'true');
  await expect(version(page, 'One week')).toContainText('3 concerts · Wien, Praha, Berlin');
  await expect(version(page, 'Short')).toContainText('1 concert · Wien');

  await expect(dayRow(page, 0)).toContainText('Lisbon → Wien');
  await expect(dayRow(page, 4).getByRole('link', { name: Alder.name })).toBeVisible();
  await expect(dayRow(page, 4)).toContainText('Favorite');
  await expect(dayRow(page, 5)).toContainText(/Wien → Praha~3\.8 h by train or bus, after work · ~€39/);
  await expect(dayRow(page, 7)).toContainText('Praha → Berlin');
  await expect(dayRow(page, 8)).toContainText('Berlin → Lisbon');

  const costs = page.getByRole('region', { name: 'What it costs' });
  await expect(costs.getByText('Housing, 8 nights')).toBeVisible();
  await expect(costs.getByText('~€560', { exact: true })).toBeVisible(); // 8 nights of €70
  await expect(costs.getByText('~€31', { exact: true })).toBeVisible();
  await expect(costs.getByText(`Not in the sum: the tickets for ${Birch.name} in Praha (CZK 900) and ${Cedar.name} in Berlin.`)).toBeVisible();
  const ddmm = (day: number) => new Date(day * 1000).toISOString().slice(5, 10).split('-').reverse().join('');
  await expect(costs.getByRole('link', { name: 'Flight there' })).toHaveAttribute('href', new RegExp(`^https://www\\.aviasales\\.com/search/LIS${ddmm(on(0))}[A-Z]{3}1$`));
  await expect(costs.getByRole('link', { name: 'Flight back' })).toHaveAttribute('href', new RegExp(`^https://www\\.aviasales\\.com/search/[A-Z]{3}${ddmm(on(8))}LIS1$`));
  await expect(costs.getByRole('link', { name: 'Wien to Praha' })).toHaveAttribute('href', /google\.com\/maps\/dir\/\?api=1&origin=Wien%2C\+Austria&destination=Praha%2C\+Czech\+Republic&travelmode=transit/);
  await expect(page.getByRole('region', { name: 'Map of the route: Wien, Praha, Berlin' })).toBeVisible();
  await fine(page);

  await version(page, 'Short').click();
  await expect(version(page, 'Short')).toHaveAttribute('aria-pressed', 'true');
  await expect(costs.getByText('Housing, 2 nights')).toBeVisible();
  await expect(costs.getByRole('link', { name: 'Flights there and back' })).toHaveAttribute('href', new RegExp(`/search/LIS${ddmm(on(3))}VIE${ddmm(on(5))}1$`));
});

test('changes by hand: swap, add, take out, must, undo; reload and Back keep them', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Praha', day: 5, plays: 1 } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const done = page.getByRole('status').filter({ hasText: 'Undo' });
  const has = (name: string) => page.getByRole('button', { name: `Take out ${name}` });
  await expect(has(Birch.name)).toBeVisible();

  // Wien on Wednesday and Praha on Thursday: no time for the ride
  await expect(dayRow(page, 5)).toContainText(`instead of ${Alder.name}: ~3.8 h from Wien to Praha on a work day`);
  await page.getByRole('button', { name: `Swap in ${Cedar.name}, Praha` }).click();
  await expect(done).toContainText(`${Cedar.name} instead of ${Alder.name}`);
  await expect(has(Cedar.name)).toBeVisible();
  await expect(has(Alder.name)).toBeHidden();
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect(has(Alder.name)).toBeVisible();
  await expect(done).toBeHidden();

  await has(Birch.name).click();
  await expect(has(Birch.name)).toBeHidden();
  await expect(version(page, 'One week')).toContainText('1 concert · Wien');
  await page.reload();
  await expect(has(Alder.name)).toBeVisible();
  await expect(has(Birch.name)).toBeHidden();

  await page.getByRole('button', { name: `Add ${Birch.name}, Praha` }).click();
  const pin = page.getByRole('button', { name: `Must see ${Birch.name}` });
  await pin.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Trip around ${Alder.name} and ${Birch.name}`);
  await fine(page);

  await page.getByRole('link', { name: Birch.name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/concerts/${Birch.id}`));
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Trip around ${Alder.name} and ${Birch.name}`);
});

test('the first and the last day move', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 1 }, Birch: { city: 'Praha', day: 4 } });
  await page.goto(`/trips/plan?must=${Birch.id}`);
  const leave = page.getByRole('group', { name: 'Leave' });
  await expect(leave).toContainText(dayText(on(0)));
  await leave.getByRole('button', { name: 'Leave a day later' }).click();
  await leave.getByRole('button', { name: 'Leave a day later' }).click();
  await expect(leave).toContainText(dayText(on(2)));
  await expect(page.getByRole('status').filter({ hasText: 'Undo' })).toContainText('1 concert no longer fits');
  await expect(page.getByRole('button', { name: `Take out ${Alder.name}` })).toBeHidden();
  // A concert needs a night after it
  const back = page.getByRole('group', { name: 'Return' });
  for (let i = 0; i < 3; i++) await back.getByRole('button', { name: 'Return a day earlier' }).click();
  await expect(back).toContainText(dayText(on(5)));
  await expect(page.getByRole('button', { name: `Take out ${Birch.name}` })).toBeVisible();
});

test('a must at the edge asks for the concerts around it', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 13 }, Cedar: { city: 'Wien', day: 21, favorite: true } });
  await page.goto(`/trips/plan?must=${Alder.id}&len=two`);
  await expect(version(page, 'Two weeks')).toContainText('2 concerts · Wien');
  await page.getByRole('button', { name: `Must see ${Birch.name}` }).click();
  await page.getByRole('button', { name: `Must see ${Alder.name}` }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Trip around ${Birch.name}`);
  // Cedar is 17 days after the concert the page was opened for: no version can be picked before it is there
  await expect(version(page, 'Two weeks')).toHaveAttribute('aria-pressed', 'true');
  await version(page, 'Two weeks').click();
  await expect(page.getByRole('button', { name: `Take out ${Cedar.name}` })).toBeVisible();
});

test('a concert the user is going to elsewhere is named, and one that was put off', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Paris', day: 5 } });
  await prisma.userConcert.create({ data: { userId: user.id, concertId: Cedar.id, status: 'GOING', createdAt: 0, updatedAt: 0 } });
  const text = `Not on this trip, though you are going: ${Cedar.name} in Paris, ${dayText(on(5))}.`;
  await page.goto(`/?concert=${Alder.id}`);
  await expect(panel(page).getByText(text)).toBeVisible();
  const days = `out=${concertDayKey(on(0))}&back=${concertDayKey(on(8))}&with=${Alder.id},${Birch.id}`;
  await prisma.concert.update({ where: { id: Birch.id }, data: { dateStart: on(34), dateEnd: on(34) } });
  await page.goto(`/trips/plan?must=${Alder.id}&${days}`);
  await expect(page.getByText(text)).toBeVisible();
  await expect(page.getByText(`${Birch.name} is on ${dayText(on(34))} now and no longer fits this trip.`)).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Plan around it' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Trip around ${Birch.name}`);
  await expect(page.getByRole('button', { name: `Take out ${Birch.name}` })).toBeVisible();
});

test('limits in the settings change the plan', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  await page.goto('/settings');
  const trips = page.getByRole('region', { name: 'Trips' });
  await trips.getByLabel('The longest ride').selectOption('3');
  await expect(trips.getByText('Saved.')).toBeVisible();
  await trips.getByLabel('The longest trip').selectOption('9');
  await expect(trips.getByText('Saved.')).toBeVisible();
  await trips.getByLabel('a night').fill('5000');
  await trips.getByLabel('a night').press('Enter');
  await expect(trips.getByText('A night costs from 0 to 1000 euros.')).toBeVisible();
  await trips.getByLabel('a night').fill('50');
  await trips.getByLabel('a night').press('Enter');
  await expect(trips.getByText('Saved.')).toBeVisible();

  await page.goto(`/trips/plan?must=${Alder.id}`);
  await expect(page.getByText('Longer than your 9 days.')).toBeVisible();
  await expect(page.getByText('~€400', { exact: true })).toBeVisible(); // 8 nights of €50
  await expect(page.getByRole('button', { name: `Take out ${Birch.name}` })).toBeHidden(); // 3.8 h
  await page.getByRole('link', { name: 'Change' }).click();
  await expect(trips.getByLabel('a night')).toHaveValue('50');
  await trips.getByLabel('a night').fill('20');
  await trips.getByLabel('a night').press('Enter');
  await expect(trips.getByText('Saved.')).toBeVisible();
  await page.goBack();
  await expect(page.getByText('~€160', { exact: true })).toBeVisible(); // 8 nights of €20
});

test('many concerts on one day, one that vanished, and flights on the day of a concert', async ({ page, user }) => {
  const { Alder, Birch, Hazel } = await shows(user, {
    Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 6 }, Cedar: { city: 'Wien', day: 5, plays: 9 }, Dogwood: { city: 'Praha', day: 5, plays: 8 }, Elm: { city: 'Wien', day: 5, plays: 7 }, Fir: { city: 'Wien', day: 5, plays: 6 },
    Hazel: { city: 'Wien', day: 7 },
  });
  await prisma.concert.update({ where: { id: Birch.id }, data: { delistedAt: Math.floor(Date.now() / 1000) } });
  await page.goto(`/trips/plan?must=${Alder.id}&out=${concertDayKey(on(4))}&back=${concertDayKey(on(7))}&with=${Alder.id},${Birch.id},${Hazel.id}`);
  await expect(dayRow(page, 0)).toContainText('Too late for the first concert');
  await expect(dayRow(page, 3)).toContainText('The last concert is that evening');
  await expect(dayRow(page, 2)).toContainText('No longer listed at the source');

  const others = dayRow(page, 1).getByRole('list', { name: 'Other concerts of yours' }).getByRole('listitem');
  await expect(others).toHaveCount(2);
  await dayRow(page, 1).getByRole('button', { name: '2 more on this day' }).click();
  await expect(others).toHaveCount(4);
  await expect(dayRow(page, 1).getByRole('button', { name: 'more on this day' })).toBeHidden();
  await fine(page);

  // One end moves: what was tight at the other stays
  await page.getByRole('button', { name: 'Return a day later' }).click();
  await expect(dayRow(page, 3)).not.toContainText('The last concert is that evening');
  await expect(page.getByRole('button', { name: `Take out ${Alder.name}` })).toBeVisible();
});

test('a concert no trip can hold says why', async ({ page, user }) => {
  const tomorrow = (serverToday() + DAY - SAT) / DAY;
  // İstanbul is too far from Lisbon to leave on the day itself, whatever weekday it is
  const { Alder, Birch } = await shows(user, { Alder: { city: 'İstanbul', day: tomorrow }, Birch: { city: 'Wien', day: 0, days: 20 } });
  await page.goto(`/?concert=${Alder.id}`);
  await expect(panel(page).getByText('There is not enough time left before the concert.')).toBeVisible();
  await expect(panel(page).getByRole('link', { name: 'Your limits' })).toBeHidden();
  await page.goto(`/?concert=${Birch.id}`);
  await expect(panel(page).getByText('The concert doesn’t fit into two weeks.')).toBeVisible();

  // The home city above the limits answers last, and moves them down
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  await page.route('**/api/settings/home', async (route) => {
    await held;
    await route.continue();
  });
  await panel(page).getByRole('link', { name: 'Your limits' }).click();
  const limit = page.getByRole('region', { name: 'Trips' }).getByLabel('The longest trip');
  await expect(limit).toBeVisible();
  answer();
  await expect(page.getByRole('region', { name: 'Home city' }).getByText('Lisbon, Portugal')).toBeVisible();
  await expect(limit).toBeInViewport();
});

test('without a home city it says what is missing', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await prisma.userSetting.deleteMany({ where: { userId: user.id, key: 'HOME_CITY' } });
  await page.goto(`/?concert=${Alder.id}`);
  await expect(panel(page).getByRole('link', { name: 'Set your home city' })).toHaveAttribute('href', '/settings');
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await expect(page.getByText('Set your home city first')).toBeVisible();
  await fine(page);

  await page.getByRole('link', { name: 'Set your home city' }).click();
  const home = page.getByRole('region', { name: 'Home city' });
  await home.getByLabel('City name').fill('lisbon');
  await home.getByRole('button', { name: 'Search' }).click();
  await home.getByRole('button', { name: 'Lisbon, Portugal' }).click();
  await expect(home.getByText('Saved: Lisbon, Portugal.')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Trip around ${Alder.name}`);
});

test('what can’t be planned says why: gone, over, at home, nowhere, a wrong address', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Praha', day: (serverToday() - SAT) / DAY }, Birch: { city: 'Wien', day: 4 }, Cedar: { city: 'Graz', day: 4 } });
  await prisma.userSetting.updateMany({ where: { userId: user.id, key: 'HOME_CITY' }, data: { value: JSON.stringify({ name: 'Vienna, Austria', lat: 48.2082, lon: 16.3738 }) } });
  for (const [address, text] of [
    ['', 'There is no concert to plan it around.'],
    ['?must=999999999', 'There is no concert to plan it around.'],
    ['?must=x', 'There is no concert to plan it around.'],
    ['?out=2020-01-01&back=2020-01-09&with=1', 'Nothing is left of this plan'],
    [`?must=${Alder.id}`, 'This concert is over, or it is today.'],
    [`?must=${Birch.id}`, 'This concert is in your home city, or an evening away from it.'],
    [`?must=${Cedar.id}`, 'We don’t know yet where the city of this concert is.'],
  ]) {
    await page.goto(`/trips/plan${address}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Plan a trip' })).toBeVisible();
    await expect(page.getByText(text)).toBeVisible();
  }
});

test('the same ride twice: its search goes with it', async ({ page, user }) => {
  const { Alder, Birch, Cedar, Dogwood } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Wien', day: 8 }, Dogwood: { city: 'Praha', day: 10 } });
  const all = [Alder, Birch, Cedar, Dogwood].map((c) => c.id).join();
  await page.goto(`/trips/plan?must=${Birch.id}&out=${concertDayKey(on(0))}&back=${concertDayKey(on(14))}&with=${all}`);
  const link = page.getByRole('region', { name: 'What it costs' }).getByRole('link', { name: 'Wien to Praha' });
  await expect(link).toHaveCount(2);
  await page.getByRole('button', { name: `Take out ${Alder.name}` }).click();
  await expect(link).toHaveCount(1);
});

test('the only concert is taken out and comes back', async ({ page, user }) => {
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  const costs = page.getByRole('region', { name: 'What it costs' });
  const empty = page.getByText('No concert is left in this trip. Add one below, or undo.');
  await expect(costs).toBeVisible();
  await page.getByRole('button', { name: `Take out ${Alder.name}` }).click();
  await expect(empty).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: `Trip ${span(0, 8)}` })).toBeVisible();
  await expect(costs).toHaveCount(0);
  await expect(page.getByRole('region', { name: /^Map of the route/ })).toHaveCount(0);
  await fine(page);

  await dayRow(page, 4).getByRole('button', { name: `Add ${Alder.name}` }).click();
  await expect(empty).toHaveCount(0);
  await expect(costs).toBeVisible();
});
