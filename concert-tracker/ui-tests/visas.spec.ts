/**
 * What a trip takes at the borders (#219): the passport in the settings, and the word on plans, saved trips and good
 * weeks. The user lives in Istanbul and has a passport of Turkey: a visa for the Schengen countries, none for Georgia.
 */
import type { Page } from '@playwright/test';
import { concertDayKey } from '../lib/concertDates';
import { retryWrite } from '../lib/retryWrite';
import rules from '../lib/trips/entryRules.json';
import { daysText } from '../lib/trips/view';
import { SCHENGEN, type Own } from '../lib/trips/visas';
import { getVisas, setVisas } from '../lib/trips/visaSettings';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';
import { DAY, on, shows } from './trip-shows';

const settings = (page: Page) => page.getByRole('region', { name: 'Visas' });
const said = (page: Page) => settings(page).getByRole('status');
const country = (page: Page, name: string) => settings(page).getByRole('list', { name: 'Countries' }).getByRole('listitem').filter({ has: page.getByRole('combobox', { name, exact: true }) });
const weeks = (page: Page) => page.getByRole('list', { name: 'Good weeks for a trip' }).getByRole('listitem');
const card = (page: Page) => page.getByRole('region', { name: 'Visas' });
const easy = (page: Page) => page.getByRole('checkbox', { name: 'Only where I need no new visa' });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
};
const shortDay = (day: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(day * 1000);
/** Six weeks before a trip that begins so many days after SAT. */
const applyBy = (out: number) => `Visa: apply by ${shortDay(on(out) - 42 * DAY).replace('Sept', 'Sep')}`;
const [VISA, FREE] = [daysText({ out: on(0), back: on(8) }, true), daysText({ out: on(28), back: on(36) }, true)];

/** At home in Istanbul, and only the test's concerts on their list: a week in Wien and Praha, and one in Tbilisi. */
async function twoWeeks(user: Account) {
  await retryWrite(() => prisma.$transaction([
    prisma.userArtist.deleteMany({ where: { userId: user.id } }), prisma.userConcert.deleteMany({ where: { userId: user.id } }),
    prisma.userSetting.updateMany({ where: { userId: user.id, key: 'HOME_CITY' }, data: { value: JSON.stringify({ name: 'Istanbul, Turkey', lat: 41.0082, lon: 28.9784 }) } }),
  ]));
  return shows(user, {
    Alder: { city: 'Wien', day: 4, favorite: true }, Birch: { city: 'Praha', day: 6, favorite: true },
    Cedar: { city: 'Tbilisi', day: 32, favorite: true }, Dogwood: { city: 'Tbilisi', day: 34, favorite: true },
  });
}
/** They have a passport of Turkey already, and say this of the Schengen countries. */
const turkish = (user: Account, own?: Partial<Own> & Pick<Own, 'say'>) =>
  setVisas(user.id, { passport: 'tr', own: own ? { [SCHENGEN]: { until: null, weeks: null, ...own } } : {} });
async function choose(page: Page, passport: string) {
  await settings(page).getByRole('combobox', { name: 'Your passport' }).selectOption(passport);
  await expect(said(page)).toHaveText('Saved.');
}

test('the weeks lead to the passport, and with one they say which of them takes a visa', async ({ page, user }) => {
  await twoWeeks(user);
  await page.goto('/trips');
  await expect(weeks(page)).toHaveCount(2);
  await expect(weeks(page).first()).not.toContainText(/visa/i);
  await expect(easy(page)).toHaveCount(0);
  await page.getByRole('link', { name: 'Which of them take a visa?' }).click();
  await expect(settings(page)).toBeInViewport();
  await expect(settings(page)).toContainText('Only you see this');
  await choose(page, 'Turkey');
  await expect(country(page, 'Schengen countries')).toContainText('You need a visa');
  await expect(settings(page).getByRole('link', { name: 'Wikipedia’s article' })).toHaveAttribute('href', /^https:\/\/en\.wikipedia\.org\/wiki\/Visa_requirements_for_Turkish_citizens/);
  await expect(settings(page).getByRole('link', { name: 'CC BY-SA 4.0' })).toBeVisible();
  await fine(page);

  await page.goto('/trips');
  await expect(weeks(page).filter({ hasText: VISA })).toContainText(applyBy(0));
  await expect(weeks(page).filter({ hasText: FREE })).toContainText('No visa needed');
});

test('only the weeks that take no new visa', async ({ page, user }) => {
  await twoWeeks(user);
  await turkish(user);
  await page.goto('/trips');
  const [visa, free] = [weeks(page).filter({ hasText: VISA }), weeks(page).filter({ hasText: FREE })];
  await expect(visa).toBeVisible();
  await fine(page);
  await easy(page).check();
  await expect(visa).toHaveCount(0);
  await expect(free).toBeVisible();
  await expect(page).toHaveURL(/visa=none/);
  await page.reload();
  await expect(easy(page)).toBeChecked();
  await expect(weeks(page)).toHaveCount(1);
  await easy(page).uncheck();
  await expect(visa).toBeVisible();
});

test('a plan, a saved trip and the page of its concert have the word, too', async ({ page, user }) => {
  const { Alder } = await twoWeeks(user);
  await turkish(user);
  await page.goto('/trips');
  await weeks(page).filter({ hasText: VISA }).getByRole('link').click();
  await expect(card(page)).toContainText(`Schengen countries${applyBy(0)}`);
  await expect(card(page)).toContainText('6 weeks before the trip');
  await expect(card(page)).toContainText('For a passport of Turkey');
  await fine(page);
  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Wien and Praha');
  await expect(card(page)).toContainText(applyBy(0));
  await page.goto('/trips');
  await expect(page.getByRole('list', { name: 'Trips to come' }).getByRole('listitem')).toContainText(applyBy(0));

  await page.goto(`/concerts/${Alder.id}`);
  await expect(page.getByRole('region', { name: 'Make it a trip' })).toContainText(/Schengen countries\s*Visa: apply by/);
});

/** What the settings have of the Schengen countries. */
const ofSchengen = (page: Page) => {
  const schengen = country(page, 'Schengen countries');
  return {
    say: schengen.getByRole('combobox', { name: 'Schengen countries' }),
    until: schengen.getByLabel('Schengen countries: the visa is valid until'),
    ahead: schengen.getByLabel('Schengen countries: weeks before the trip to apply'),
  };
};

test('a visa that ends before the trip does is none', async ({ page, user }) => {
  await twoWeeks(user);
  await turkish(user);
  const { say, until } = ofSchengen(page);
  const visa = weeks(page).filter({ hasText: VISA });
  await page.goto('/settings#visas');
  await say.selectOption('I have a visa');
  await until.fill(concertDayKey(on(7)));
  await expect(said(page)).toHaveText('Saved.');
  await page.goto('/trips');
  await expect(visa).toContainText(applyBy(0));
  await visa.getByRole('link').click();
  await expect(card(page)).toContainText('before the trip does. You need a visa');
  await card(page).getByRole('link', { name: 'My passport and visas' }).click();
  await expect(settings(page)).toBeInViewport();
  await expect(until).toHaveValue(concertDayKey(on(7)));
  await until.fill(concertDayKey(on(8)));
  await expect(said(page)).toHaveText('Saved.');
  await page.goto('/trips?visa=none');
  await expect(visa).toContainText('You have a visa');
});

test('the day of a visa on the page is the one that is stored', async ({ page, user, allowErrors }) => {
  allowErrors(/ERR_FAILED/);
  await turkish(user, { say: 'have', until: on(8) });
  const { say, until } = ofSchengen(page);
  await page.goto('/settings#visas');
  await expect(until).toHaveValue(concertDayKey(on(8)));
  await fine(page);
  await page.route('**/api/settings/visas', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await until.fill(concertDayKey(on(9)));
  await expect(said(page)).toHaveText("Couldn't save. Try again.");
  await expect(until).toHaveValue(concertDayKey(on(8)));
  await page.unroute('**/api/settings/visas');
  await say.selectOption('I have applied for a visa');
  await expect(said(page)).toHaveText('Saved.');
  await say.selectOption('I have a visa');
  await expect(until).toHaveValue('');
  await until.fill(concertDayKey(on(8)));
  await expect.poll(() => getVisas(user.id)).toEqual({ passport: 'tr', own: { [SCHENGEN]: { say: 'have', until: on(8), weeks: null } } });
  await expect(said(page)).toHaveText('Saved.');
});

test('a week it is too late to apply for comes last, whatever comes first', async ({ page, user }) => {
  await twoWeeks(user);
  await turkish(user, { say: 'have', until: on(8) });
  const { say, ahead } = ofSchengen(page);
  await page.goto('/settings#visas');
  await say.selectOption('As the rules say');
  await expect(ahead).toHaveValue('6');
  await ahead.fill('52');
  await ahead.press('Enter');
  await expect.poll(() => getVisas(user.id)).toMatchObject({ own: { [SCHENGEN]: { say: 'rules', weeks: 52 } } });
  await expect(said(page)).toHaveText('Saved.');
  await page.goto('/trips?first=soon');
  await expect(weeks(page).last()).toContainText(VISA);
  await expect(weeks(page).last()).toContainText('Too late for a visa');
  await expect(weeks(page)).toHaveCount(2);
});

test('where the user won’t go, no week is suggested', async ({ page, user }) => {
  await twoWeeks(user);
  await turkish(user);
  await page.goto('/settings#visas');
  await ofSchengen(page).say.selectOption('I won’t go there');
  await expect(said(page)).toHaveText('Saved.');
  await page.goto('/trips');
  await expect(weeks(page)).toHaveCount(1);
  await expect(weeks(page)).toContainText(FREE);
});

test('any country can be added, and all of it deleted', async ({ page, user, allowErrors }) => {
  allowErrors(/ERR_FAILED/);
  await twoWeeks(user);
  await page.goto('/settings#visas');
  await choose(page, 'Turkey');
  await settings(page).getByRole('combobox', { name: 'Another country' }).selectOption('Japan');
  const japan = country(page, 'Japan');
  await expect(japan).toContainText('No visa needed');

  await page.route('**/api/settings/visas', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await japan.getByRole('combobox').selectOption('I won’t go there');
  await expect(said(page)).toHaveText("Couldn't save. Try again.");
  await expect(japan.getByRole('combobox')).toHaveValue('rules');
  await page.unroute('**/api/settings/visas');
  await japan.getByRole('combobox').selectOption('I won’t go there');
  await expect(said(page)).toHaveText('Saved.');
  await page.reload();
  await expect(japan.getByRole('combobox')).toHaveValue('no');

  const remove = settings(page).getByRole('button', { name: 'Delete my passport and visas' });
  await remove.click();
  await expect(said(page)).toContainText('Your passport and visas are deleted.');
  await expect(settings(page).getByRole('list', { name: 'Countries' })).toHaveCount(0);
  expect(await prisma.userSetting.count({ where: { userId: user.id, key: 'TRIP_VISAS' } })).toBe(0);
  await said(page).getByRole('button', { name: 'Undo' }).click();
  await expect(japan.getByRole('combobox')).toHaveValue('no');
  await expect(said(page)).toHaveText('Saved.');
  await remove.click();
  await expect(said(page)).toContainText('deleted');
  await page.goto('/trips');
  await expect(weeks(page)).toHaveCount(2);
  await expect(weeks(page).first()).not.toContainText(/visa/i);
});

/** At home in London, and concerts on both sides of a border: in Edirne, whose nearest airport is Burgas, and in İstanbul and Burgas on one day. */
async function acrossTheBorder(user: Account) {
  const town = async (name: string, like: string, latitude: number, longitude: number) => {
    const { id: _, ...city } = await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: like } });
    return (await prisma.cityMapping.create({ data: { ...city, originalCity: `${user.username} ${name}`, latitude, longitude } })).originalCity;
  };
  const edirne = await town('Edirne', 'İstanbul', 41.6771, 26.5557);
  const burgas = await town('Burgas', 'Sofia', 42.5048, 27.4626);
  await prisma.userSetting.updateMany({ where: { userId: user.id, key: 'HOME_CITY' }, data: { value: JSON.stringify({ name: 'London, United Kingdom', lat: 51.5074, lon: -0.1278 }) } });
  return shows(user, { Alder: { city: edirne, day: 4 }, Birch: { city: 'İstanbul', day: 32 }, Cedar: { city: burgas, day: 32 } });
}

test('a plan asks for the passport, also for one that can’t be read any more', async ({ page, user }) => {
  const { Alder } = await acrossTheBorder(user);
  const at = Math.floor(Date.now() / 1000);
  await prisma.userSetting.create({ data: { userId: user.id, key: 'TRIP_VISAS', value: 'something else', valueType: 'string', createdAt: at, updatedAt: at } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await fine(page);
  await card(page).getByRole('link', { name: 'Set your passport' }).click();
  await expect(settings(page).getByText('can’t be read any more')).toBeVisible();
  await fine(page);
  await choose(page, 'Turkey');
  await expect(settings(page).getByText('can’t be read any more')).toHaveCount(0);
});

test('a plan has the word on the country of its airport', async ({ page, user }) => {
  const { Alder } = await acrossTheBorder(user);
  await turkish(user);
  await page.goto(`/trips/plan?must=${Alder.id}`);
  await expect(card(page).getByRole('listitem').filter({ hasText: 'Schengen countries' })).toContainText('The nearest airport, BOJ, is there.');
  await expect(card(page).getByRole('listitem').filter({ hasText: 'Turkey' })).toContainText('No visa needed');
  await fine(page);
});

test('a plan has the word on other concerts across the border', async ({ page, user }) => {
  const { Birch } = await acrossTheBorder(user);
  await turkish(user);
  await page.goto(`/trips/plan?must=${Birch.id}`);
  await expect(page.getByRole('list', { name: 'Other concerts of yours' }).getByRole('listitem').filter({ hasText: 'Cedar' })).toContainText('Visa: apply by');
  await expect(card(page)).not.toContainText('Schengen');
  await fine(page);
});

/** When the article was read, it was another day here than in Greenwich. */
const { asOf } = rules.passports.tr;
test.describe('far away, in the dark', () => {
  test.use({ timezoneId: new Date(asOf * 1000).getUTCHours() < 10 ? 'Pacific/Honolulu' : 'Pacific/Kiritimati', colorScheme: 'dark' });

  test('the rules are of the article’s own day, and the field for a visa’s date is a dark one', async ({ page, user }) => {
    await twoWeeks(user);
    await page.goto('/settings#visas');
    await choose(page, 'Turkey');
    const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(asOf * 1000);
    await expect(settings(page)).toContainText(`article of ${day}`);
    await page.reload();
    await expect(settings(page)).toContainText(`article of ${day}`);
    await country(page, 'Schengen countries').getByRole('combobox').selectOption({ label: 'I have a visa' });
    await expect(country(page, 'Schengen countries').locator('input[type=date]')).toHaveCSS('color-scheme', 'dark');
    await fine(page);
  });
});
