/** Good weeks for a trip, found by the app (#218): their order, one that becomes a trip, and one the user doesn't want. */
import type { Page } from '@playwright/test';
import { concertDayKey } from '../lib/concertDates';
import { retryWrite } from '../lib/retryWrite';
import { daysText } from '../lib/trips/view';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';
import { on, shows } from './trip-shows';

const list = (page: Page) => page.getByRole('list', { name: 'Good weeks for a trip' }).getByRole('listitem');
const title = (page: Page) => page.getByRole('heading', { level: 1 });
const said = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Close' }) });
const week = (out: number, back: number) => daysText({ out: on(out), back: on(back) }, true);
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
};
/** Only the concerts of the test are on their list. */
const nothingElse = (user: Account) => retryWrite(() => prisma.$transaction([prisma.userArtist.deleteMany({ where: { userId: user.id } }), prisma.userConcert.deleteMany({ where: { userId: user.id } })]));

test('good weeks are listed in the order the user wants, and one becomes a trip', async ({ page, user }) => {
  await nothingElse(user);
  const { Alder, Birch, Cedar, Dogwood } = await shows(user, {
    Alder: { city: 'Wien', day: 4, favorite: true }, Birch: { city: 'Praha', day: 6, favorite: true }, Cedar: { city: 'Berlin', day: 7 }, // the best ones
    Dogwood: { city: 'Wien', day: 28, plays: 1 }, Elm: { city: 'Wien', day: 29, plays: 1 }, // two evenings: the cheapest
    Fir: { city: 'Athens', day: -10, plays: 1 }, Gorse: { city: 'Athens', day: -8, plays: 1 }, // the soonest
  });
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Trips' }).click();
  await expect(title(page)).toHaveText('Trips');
  const [soon, best, cheap] = [week(-14, -6), week(0, 8), week(28, 30)];
  const titles = () => list(page).getByRole('heading');
  await expect(titles()).toHaveCount(3);
  await expect(titles().first()).toHaveText(best);
  await expect(list(page).first()).toContainText('Wien → Praha → Berlin');
  await expect(list(page).first()).toContainText(`${Alder.name}, ${Birch.name} and ${Cedar.name}`);
  await expect(list(page).first()).toContainText(/~€[\d,]+ \+ 3 tickets · 3 concerts/);
  await fine(page);

  const order = page.getByRole('combobox', { name: 'First' });
  await order.selectOption('the soonest');
  await expect(titles()).toHaveText([soon, best, cheap]);
  await order.selectOption('the cheapest');
  await expect(titles().first()).toHaveText(cheap);

  // As a plan, and with Back the same order
  await list(page).first().getByRole('link').click();
  await expect(title(page)).toHaveText(`Trip ${daysText({ out: on(28), back: on(30) })}`);
  await expect(page.getByRole('button', { name: `Take out ${Dogwood.name}` })).toBeVisible();
  await page.goBack();
  await expect(order).toHaveValue('cheap');
  await expect(titles().first()).toHaveText(cheap);

  await titles().filter({ hasText: best }).getByRole('link').click();
  await expect(title(page)).toHaveText(`Trip ${daysText({ out: on(0), back: on(8) })}`);
  await page.getByRole('button', { name: 'Return a day later' }).click();
  await page.getByRole('button', { name: `Take out ${Cedar.name}` }).click();
  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(title(page)).toHaveText('Wien and Praha');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Trips' }).click();
  await expect(page.getByRole('list', { name: 'Trips to come' }).getByRole('listitem')).toHaveCount(1);
  await expect(titles().filter({ hasText: cheap })).toBeVisible();
  await expect(titles().filter({ hasText: best })).toHaveCount(0); // its days are taken
});

test('a week the user doesn’t want stays away until a new concert joins it', async ({ page, user, allowErrors }) => {
  allowErrors(/ERR_FAILED/);
  await nothingElse(user);
  await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Wien', day: 32 }, Dogwood: { city: 'Praha', day: 34 } });
  await page.goto('/trips');
  await expect(list(page)).toHaveCount(2);
  const one = list(page).filter({ hasText: week(0, 8) });
  const no = one.getByRole('button', { name: `Not interested in ${daysText({ out: on(0), back: on(8) })}` });

  await page.route('**/api/trips/weeks', (route) => route.abort());
  await no.click();
  await expect(said(page)).toContainText('That is not saved');
  await expect(one).toBeVisible();
  await page.unroute('**/api/trips/weeks');

  await no.click();
  await expect(one).toHaveCount(0);
  await expect(said(page)).toContainText('won’t be suggested again, unless a new concert is added');
  await fine(page);
  await page.route('**/api/trips/weeks?id=*', (route) => route.abort());
  await said(page).getByRole('button', { name: 'Undo' }).click();
  await expect(said(page)).toContainText('The week is not back yet');
  await page.unroute('**/api/trips/weeks?id=*');
  await said(page).getByRole('button', { name: 'Undo' }).click();
  await expect(one).toBeVisible();
  await expect(said(page)).toHaveCount(0);

  await no.click();
  await expect(said(page)).toContainText('won’t be suggested again');
  await page.reload();
  await expect(list(page)).toHaveCount(1);
  await expect(one).toHaveCount(0);
  await shows(user, { Elm: { city: 'Wien', day: 3 } });
  await page.reload();
  await expect(one).toContainText('3 concerts');
});

test('more than six: the rest on demand', async ({ page, user }) => {
  await nothingElse(user);
  const pairs = Array.from({ length: 8 }, (_, i) => [[`Alder ${i}`, { city: 'Wien', day: 4 + 14 * i }], [`Birch ${i}`, { city: 'Praha', day: 6 + 14 * i }]] as const).flat();
  await shows(user, Object.fromEntries(pairs));
  await page.goto('/trips?first=soon');
  await expect(list(page)).toHaveCount(6);
  await page.getByRole('button', { name: 'Show 2 more' }).click();
  await expect(list(page)).toHaveCount(8);
  await expect(list(page).nth(6).getByRole('link')).toBeFocused();
  await list(page).nth(7).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`out=${concertDayKey(on(98))}`));
  await page.goBack();
  await expect(list(page)).toHaveCount(8);
});

test('nothing to suggest: what would help', async ({ page, user }) => {
  await nothingElse(user);
  await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.goto('/trips');
  await expect(page.getByText('It takes concerts of two of your artists')).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'countries' })).toHaveAttribute('href', '/settings?tab=countries');
  await expect(list(page)).toHaveCount(0);
  await fine(page);
  await prisma.userSetting.deleteMany({ where: { userId: user.id, key: 'HOME_CITY' } });
  await page.reload();
  await expect(page.getByRole('link', { name: 'Set your home city' })).toHaveAttribute('href', '/settings');
  await fine(page);
});
