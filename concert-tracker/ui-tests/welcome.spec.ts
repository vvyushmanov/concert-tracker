/** The setup of the first sign-in (#198): each step does something, each can be skipped, and it opens once. */
import type { Page } from '@playwright/test';
import { FriendshipStatus } from '@prisma/client';
import { retryWrite } from '../lib/retryWrite';
import { setListed } from '../lib/spotify/account';
import { concertId, expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';

const stamps = { createdAt: 0, updatedAt: 0 };
/** As a new user begins: nothing chosen yet. */
async function begin(user: Account) {
  const where = { userId: user.id };
  // Tests beside this one write to the same tables, and the database may refuse one of them
  await retryWrite(() => prisma.$transaction([
    prisma.userSetting.deleteMany({ where }),
    prisma.userActiveCountry.deleteMany({ where }),
    prisma.userArtist.deleteMany({ where }),
    prisma.userConcert.deleteMany({ where }),
    prisma.userSetting.create({ data: { ...where, key: 'SETUP', value: 'city', valueType: 'string', createdAt: user.createdAt, updatedAt: user.createdAt } }),
  ]));
}
const step = (page: Page, title: string) => expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
const CITY = 'Where do you live?';
const COUNTRIES = 'Where would you go to a concert?';
const ARTISTS = 'Whom do you want to see?';
const NEWS = 'Should we tell you about new concerts?';
const MORE = 'Before you go';
/** Lives in Berlin, and wants to go to these countries. */
async function settled(user: Account, ...names: string[]) {
  await prisma.userSetting.create({ data: { userId: user.id, key: 'HOME_CITY', value: JSON.stringify({ name: 'Berlin, Germany', lat: 52.52, lon: 13.405 }), valueType: 'json', ...stamps } });
  const countries = await prisma.country.findMany({ where: { name: { in: names } } });
  expect(countries).toHaveLength(names.length);
  await prisma.userActiveCountry.createMany({ data: countries.map((c) => ({ userId: user.id, countryId: c.id, createdAt: 0 })) });
}
/** On Google's page. */
async function agree(page: Page, account: string) {
  await expect(page.getByRole('heading', { name: 'Choose an account' })).toBeVisible();
  await page.getByLabel('Account').fill(account);
  await page.getByRole('button', { name: 'Continue' }).click();
}
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

test.beforeEach(({ user }) => begin(user));

test('a new user chooses a city and countries', async ({ page, user, allowErrors }) => {
  allowErrors(/400/); // Neverland
  await page.goto('/');
  await expect(page).toHaveURL('/welcome');
  await step(page, CITY);
  await expect(page.getByText(`Welcome, ${user.username}! A few short questions.`)).toBeVisible();
  await fine(page);
  await page.getByLabel('City name').fill('Lisbon');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('button', { name: 'Lisbon, Portugal' }).click();
  await expect(page.getByText('Saved: Lisbon, Portugal.')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();

  await step(page, COUNTRIES);
  const countries = page.getByRole('region', { name: 'Countries' });
  await expect(countries.getByRole('button').first()).toHaveText('Portugal'); // where they live comes first
  await countries.getByRole('button', { name: 'Germany' }).click();
  await expect(page.getByText('Germany is on your list.')).toBeVisible();
  await countries.getByLabel('Another country').fill('Neverland');
  await countries.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText('No country is called “Neverland”.')).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await step(page, ARTISTS);
  expect(await prisma.userActiveCountry.count({ where: { userId: user.id } })).toBe(1);
});

test('then artists, and sees their concerts', async ({ page, user }) => {
  const germany = await prisma.country.findFirstOrThrow({ where: { name: 'Germany' } });
  await prisma.userActiveCountry.create({ data: { userId: user.id, countryId: germany.id, createdAt: 0 } });
  await prisma.userSetting.updateMany({ where: { userId: user.id, key: 'SETUP' }, data: { value: 'artists' } });
  await page.goto('/');
  await expect(page).toHaveURL('/welcome');
  await step(page, ARTISTS);
  await expect(page.getByText('You follow nobody yet.')).toBeVisible();
  // Not everybody likes what is on stage: the search is not hidden below it
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Search by name', 'On stage in your countries']);
  const soon = page.getByRole('region', { name: 'On stage in your countries' });
  const first = soon.getByRole('button').first();
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  const second = soon.getByRole('button').nth(1);
  await second.click();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await second.click(); // not them, after all
  await expect(second).toHaveAttribute('aria-pressed', 'false');
  await page.getByLabel('Follow an artist').fill('Glass Cath');
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Following' })).toBeVisible();
  await expect(page.getByText('You follow 2 artists.')).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Next' }).click();

  await step(page, NEWS);
  await expect(page.getByLabel('Tell me in the app')).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Next' }).click();

  await step(page, MORE); // Google is offered, the passport isn't: no city
  await expect(page.getByRole('region', { name: 'Sign in with Google, too' })).toBeVisible();
  await expect(page.getByLabel('Your passport')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show my concerts' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Concerts' })).toBeVisible();
  await expect(page.getByText(/^[1-9]\d* upcoming shows?/)).toBeAttached();
});

test('every step can be skipped, and it goes on where it was', async ({ page }) => {
  await page.goto('/');
  await step(page, CITY);
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await step(page, COUNTRIES);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await step(page, ARTISTS);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await step(page, COUNTRIES);
  const stored = page.waitForResponse((r) => r.url().endsWith('/api/settings/setup') && r.request().postData() === '{"step":"artists"}');
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await stored;
  await page.goto('/');
  await step(page, ARTISTS);
  await page.goto('/welcome');
  await page.getByRole('button', { name: 'Skip the setup' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Concerts' })).toBeVisible();

  await page.goto('/welcome'); // over
  await expect(page).toHaveURL('/');
});

test('what has the focus is never under the buttons at the bottom', async ({ page }) => {
  await page.goto('/welcome?step=artists');
  const artists = page.getByRole('region', { name: 'On stage in your countries' }).getByRole('button');
  const bottom = (await page.locator('footer').boundingBox())!.y;
  await artists.first().focus();
  for (let i = 0; i < (await artists.count()); i++) {
    await expect(artists.nth(i)).toBeFocused();
    const box = (await artists.nth(i).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(bottom);
    await page.keyboard.press('Tab');
  }
});

test('Spotify is connected on the way, and shows whom they follow there', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  await setListed(user.id, true);
  await fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name: user.username, follows: ['Glass Cathedral', 'Vow of Salt'] }) });
  await page.goto('/welcome?step=artists');
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await step(page, ARTISTS);
  await expect(page.getByText("You didn't allow it on Spotify's page, so nothing was connected.")).toBeVisible();
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Agree' }).click();
  await step(page, ARTISTS);
  const found = page.getByRole('region', { name: /you don't follow yet$/ });
  await found.getByRole('listitem').filter({ hasText: 'Glass Cathedral' }).click();
  await fine(page);
  await page.getByRole('button', { name: 'Follow 1 artist' }).click();
  await expect(page.getByText('You follow 1 more artist now.')).toBeVisible();
  await expect(page.getByText('You follow 1 artist.')).toBeVisible();

  // Ticked and gone on: they are followed all the same, or it says that it didn't work
  await found.getByRole('listitem').filter({ hasText: 'Vow of Salt' }).click();
  await page.route('**/api/spotify/artists', (route) => route.fulfill({ status: 500 }), { times: 1 });
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText("The others didn't work. Try again.")).toBeVisible();
  await step(page, ARTISTS);
  await page.getByRole('button', { name: 'Next' }).click();
  await step(page, NEWS);
  expect(await prisma.userArtist.count({ where: { userId: user.id, artist: { name: { in: ['Glass Cathedral', 'Vow of Salt'] } } } })).toBe(2);
});

test('a link to a concert opens it all the same', async ({ page }) => {
  const { id } = await prisma.concert.findFirstOrThrow({ where: { eventName: { contains: 'Ashen Meridian' } } });
  await page.goto(`/?concert=${id}`);
  await expect(page.getByRole('dialog').first()).toBeVisible();
});

test('Spotify is not offered to whom it would refuse', async ({ page }) => {
  await page.goto('/welcome?step=artists');
  await step(page, ARTISTS);
  await expect(page.getByRole('region', { name: 'On stage in your countries' })).toBeVisible();
  await expect(page.getByText('Spotify')).toHaveCount(0);
});

test('Google is connected on the way, and leads back to where it was', async ({ page, user }) => {
  await settled(user, 'Austria');
  await page.goto('/welcome?step=more');
  await step(page, MORE);
  const google = page.getByRole('link', { name: 'Connect Google' });
  await fine(page);
  await google.click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await step(page, MORE);
  await expect(page.getByText("You didn't allow it on Google's page, so nothing was connected.")).toBeVisible();

  // Longer than ten minutes: the browser has forgotten what it was about
  await google.click();
  await expect(page.getByRole('heading', { name: 'Choose an account' })).toBeVisible();
  await page.context().clearCookies({ name: 'google-login' });
  await agree(page, user.username);
  await step(page, MORE);
  await expect(page.getByText("Connecting didn't work. Try again.")).toBeVisible();

  await google.click();
  await agree(page, user.username);
  await step(page, MORE);
  await expect(page.getByText('Google is connected. You can sign in with it from now on.')).toBeVisible();
  await expect(google).toHaveCount(0);
  await expect(page.getByLabel('Your passport')).toBeVisible(); // the other one is still there
  await fine(page);
  expect(await prisma.identity.count({ where: { userId: user.id, provider: 'google' } })).toBe(1);
});

test('without countries of their own, the passport is asked for all of them, and needs no visa for its own', async ({ page, user }) => {
  await settled(user);
  await page.goto('/welcome?step=more');
  const passport = page.getByRole('region', { name: 'Where do you need a visa?' });
  await passport.getByLabel('Your passport').selectOption('ge');
  // No passport's rules say anything of its own country
  await expect(passport.getByRole('term').last()).toHaveText('No visa needed');
  await expect(passport.getByRole('definition').last()).toContainText('Georgia');
});

test('the passport says at once where it takes a visa', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  await settled(user, 'Austria', 'Georgia', 'Germany');
  await page.goto('/welcome?step=more');
  const passport = page.getByRole('region', { name: 'Where do you need a visa?' });
  await page.route('**/api/settings/visas', (route) => route.fulfill({ status: 500 }), { times: 1 });
  await passport.getByLabel('Your passport').selectOption('ge');
  await expect(passport.getByRole('alert')).toHaveText('Couldn’t save. Choose it again.');
  await expect(passport.getByLabel('Your passport')).toHaveValue(''); // or the same one couldn't be chosen again
  await passport.getByLabel('Your passport').selectOption('ge');
  await expect(passport.getByRole('definition')).toHaveText(['Austria, Georgia']);
  await expect(passport.getByRole('alert')).toHaveCount(0);
  await passport.getByLabel('Your passport').selectOption('tr');
  // Who lives in Germany needs no visa for Austria, whatever the passport. Their own country isn't in it
  await expect(passport.getByRole('definition')).toHaveText(['Austria, Georgia']);
  await expect(passport.getByRole('term')).toHaveText(['No visa needed']);
  // Another one can't be saved: the stored one is back, with what it means
  await page.route('**/api/settings/visas', (route) => route.fulfill({ status: 500 }), { times: 1 });
  await passport.getByLabel('Your passport').selectOption('in');
  await expect(passport.getByRole('alert')).toBeVisible();
  await expect(passport.getByLabel('Your passport')).toHaveValue('tr');
  await expect(passport.getByRole('definition')).toHaveText(['Austria, Georgia']);
  await passport.getByLabel('Your passport').selectOption('in');
  await expect(passport.getByRole('term').first()).not.toHaveText('No visa needed');
  await expect(passport.getByRole('definition').last()).toHaveText('Austria');
  await fine(page);

  // Going on at once takes the last choice along
  await passport.getByLabel('Your passport').selectOption('de');
  await page.getByRole('button', { name: 'Show my concerts' }).click();
  await expect(page).toHaveURL('/');
  await page.goto('/settings');
  await expect(page.getByLabel('Your passport')).toHaveValue('de');
});

test('with nothing left for it there is no last step', async ({ page, user }) => {
  await prisma.identity.create({ data: { userId: user.id, provider: 'google', subject: `sub-${user.username}`, name: 'g@example.com', createdAt: 0 } });
  await settled(user, 'Germany'); // only where they live
  await page.goto('/welcome?step=more');
  await step(page, NEWS);
  await expect(page.getByText('Step 4 of 4')).toBeVisible();
  await page.getByRole('button', { name: 'Show my concerts' }).click();
  await expect(page).toHaveURL('/');
});

test('whoever was invited hears of their friend, and sees whom they want to see', async ({ page, user }) => {
  const friend = await prisma.user.create({ data: { username: `${user.username}-friend`, hashedPassword: '', ...stamps } });
  const { createdAt } = user;
  await prisma.friendship.create({ data: { userId: friend.id, friendId: user.id, status: FriendshipStatus.ACCEPTED, createdAt, updatedAt: createdAt } });
  const [shown, secret] = [await concertId('Pale Harbour', 'München'), await concertId('Ashen Meridian', 'Wien')];
  await prisma.userConcert.createMany({ data: [{ concertId: shown, isPrivate: false }, { concertId: secret, isPrivate: true }].map((c) => ({ ...c, userId: friend.id, status: 'GOING' as const, ...stamps })) });
  await page.goto('/welcome');
  await expect(page.getByText(`You and ${friend.username} are friends here: you see the concerts each other marks.`)).toBeVisible();
  await fine(page);
  await page.goto('/welcome?step=artists');
  const theirs = page.getByRole('region', { name: `Whom ${friend.username} wants to see` });
  await expect(theirs.getByRole('button')).toHaveCount(1); // not the private one
  const artist = theirs.getByRole('button', { name: /^Pale Harbour/ });
  await artist.click();
  await expect(artist).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /^Pale Harbour/ })).toHaveCount(1); // not once more among the others
  await expect(page.getByText('You follow 1 artist.')).toBeVisible();
  await fine(page);
});

test('an empty list leads back to choosing artists', async ({ page, user }) => {
  await prisma.userSetting.deleteMany({ where: { userId: user.id, key: 'SETUP' } });
  for (const path of ['/', '/calendar']) {
    await page.goto(path);
    await page.getByRole('button', { name: 'Choose artists' }).click();
    await expect(page).toHaveURL('/welcome');
    await step(page, ARTISTS);
    await page.getByRole('button', { name: 'Skip the setup' }).click();
    await expect(page).toHaveURL('/');
  }
});

test('the setup is gone through again from the settings, with what they have set', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  await prisma.userSetting.deleteMany({ where: { userId: user.id, key: 'SETUP' } });
  await settled(user, 'Germany');
  // Here since yesterday: a setup begun in the very second somebody joined is their first
  await prisma.user.update({ where: { id: user.id }, data: { createdAt: user.createdAt - 86_400 } });
  await page.goto('/settings');
  const again = page.getByRole('button', { name: 'Go through the setup again' });
  await page.route('**/api/settings/setup', (route) => route.fulfill({ status: 500 }), { times: 1 });
  await again.click();
  await expect(page.getByText('That didn’t work. Try again.')).toBeVisible();
  await again.click();
  await expect(page).toHaveURL('/welcome');
  await step(page, CITY);
  await expect(page.getByText('Everything is as you have set it.')).toBeVisible();
  await expect(page.getByText('Berlin, Germany').first()).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  await step(page, COUNTRIES);
  await expect(page.getByRole('button', { name: 'Germany', pressed: true })).toBeVisible();
});
