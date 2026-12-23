/**
 * Signing in with Google and Spotify, connecting them, and joining by an invitation (#196). The
 * providers, with the pages where people agree, are tests/fake-google.ts and tests/fake-spotify.ts.
 */
import type { Page } from '@playwright/test';
import { createInvite } from '../lib/invites';
import { concertId, expect, noSeriousProblems, panel, prisma, sideways, test, type Account } from './fixtures';

const now = () => Math.floor(Date.now() / 1000);
type Provider = 'Google' | 'Spotify';
/** On the provider's own page. */
async function agree(page: Page, provider: Provider, account: string) {
  await expect(page.getByRole('heading', { name: provider === 'Google' ? 'Choose an account' : /^Allow / })).toBeVisible();
  await page.getByLabel('Account').fill(account);
  await page.getByRole('button', { name: provider === 'Google' ? 'Continue' : 'Agree' }).click();
}
const goOn = (page: Page, provider: Provider) => page.getByRole('link', { name: `Continue with ${provider}` }).click();
/** Without the menu: what matters is that the session is gone. */
const signOut = (page: Page) => page.context().clearCookies();
async function withPassword(page: Page, user: Account) {
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
const whoIsHere = async (page: Page) => (await (await page.request.get('/api/auth/session')).json())?.user?.username;
const connect = (user: Account, provider: 'google' | 'spotify', name = user.username) =>
  prisma.identity.create({ data: { userId: user.id, provider, subject: `${provider === 'google' ? 'sub' : 'acc'}-${name}`, name, createdAt: now() } });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

test('Google is connected in the settings, and then opens the page they wanted', async ({ page, user }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(page.getByText('You have one.')).toBeVisible();
  await page.getByRole('link', { name: 'Connect Google' }).click();
  await agree(page, 'Google', user.username);
  await expect(page.getByRole('status').filter({ hasText: 'Google is connected. You can sign in with it from now on.' })).toBeVisible();
  await expect(page.getByText(`Connected: ${user.username}@example.com`)).toBeVisible();
  await expect(page).toHaveURL('/settings?tab=account'); // it isn't said again
  await fine(page);

  await signOut(page);
  const id = await concertId('Ashen Meridian', 'Wien');
  await page.goto(`/?concert=${id}`);
  await goOn(page, 'Google');
  await agree(page, 'Google', user.username);
  await expect(page).toHaveURL(`/?concert=${id}`);
  await expect(panel(page).getByRole('heading', { name: 'Ashen Meridian' })).toBeVisible();
  expect(await whoIsHere(page)).toBe(user.username);

  await page.goto('/settings?tab=account');
  await page.getByRole('button', { name: 'Disconnect Google' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Google is disconnected.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Connect Google' })).toBeVisible();
});

test('Spotify, connected by hand, signs in too', async ({ page, user }) => {
  await page.goto('/settings?tab=account');
  await page.getByRole('link', { name: 'Connect Spotify' }).click();
  await agree(page, 'Spotify', user.username);
  await expect(page.getByRole('status').filter({ hasText: 'Spotify is connected.' })).toBeVisible();
  await signOut(page);
  await page.goto('/login');
  await goOn(page, 'Spotify');
  await agree(page, 'Spotify', user.username);
  await expect(page).toHaveURL('/');
  expect(await whoIsHere(page)).toBe(user.username);
  await page.goto('/settings?tab=account');
  await expect(page.getByText(`Connected: ${user.username}`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Spotify settings' })).toBeVisible();
});

test('who signs in with Spotify has it connected, also if it was not any more', async ({ page, user }) => {
  await connect(user, 'spotify');
  await signOut(page);
  await page.goto('/login');
  await goOn(page, 'Spotify');
  await agree(page, 'Spotify', user.username);
  await expect(page).toHaveURL('/');
  await page.goto('/settings?tab=spotify');
  await expect(page.getByText(`Connected: ${user.username}`)).toBeVisible();
});

test.describe('signed out', () => {
  test.use({ signedIn: false });

  test('an account nobody has connected leads to the settings, by the password', async ({ page, user }) => {
    await page.goto('/login');
    await goOn(page, 'Google');
    await agree(page, 'Google', user.username);
    await expect(page.getByRole('alert').filter({ hasText: 'Nobody here has connected this Google account yet.' })).toBeVisible();
    expect(await whoIsHere(page)).toBeUndefined();
    await fine(page);
    await withPassword(page, user);
    await expect(page).toHaveURL('/settings?tab=account');
    await page.getByRole('link', { name: 'Connect Google' }).click();
    await agree(page, 'Google', user.username);
    await expect(page.getByText(`Connected: ${user.username}@example.com`)).toBeVisible();
  });

  test('a no at Google is no error, and the way starts only here', async ({ page, request }) => {
    await page.goto('/login?callbackUrl=/map');
    await goOn(page, 'Google');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText("You didn't allow it on Google's page.")).toBeVisible();
    await expect(page).toHaveURL(/callbackUrl=%2Fmap/);
    // From another site, and back without having gone there
    const there = async (headers: Record<string, string>) => (await request.get('/api/spotify/connect?to=sign-in', { maxRedirects: 0, headers })).headers().location;
    expect(await there({ 'sec-fetch-site': 'cross-site' })).toMatch(/\/login\?callbackUrl=%2F$/);
    expect(await there({ 'sec-fetch-site': 'same-origin' })).toContain(`${process.env.SPOTIFY_API_URL}/authorize`);
    await page.goto('/api/google/callback?state=x&code=y');
    await expect(page.getByText('That took too long. Try again.')).toBeVisible();
  });

  test('somebody joins with Google by an invitation', async ({ page, user, allowErrors }) => {
    allowErrors(/409/);
    const { token } = await createInvite(user.id, now());
    const name = `${user.username}-guest`;
    await page.goto(`/invite/${token}`);
    await expect(page.getByRole('heading', { name: `${user.username} invites you` })).toBeVisible();
    await page.getByLabel('What should others call you?').fill(user.username);
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByText('Somebody has this name already. Pick another one.')).toBeVisible();
    await expect(page.getByLabel('What should others call you?')).toHaveValue(user.username);
    await page.getByLabel('What should others call you?').fill(name);
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await agree(page, 'Google', name);
    await expect(page).toHaveURL('/artists');
    expect(await whoIsHere(page)).toBe(name);
    await page.goto('/friends');
    await expect(page.getByText(user.username, { exact: true }).first()).toBeVisible();

    // Their only way in stays, until there is a password
    await page.goto('/settings?tab=account');
    await expect(page.getByText('You have none, and need none')).toBeVisible();
    await page.getByRole('button', { name: 'Disconnect Google' }).click();
    await expect(page.getByText('This is your only way to sign in.')).toBeVisible();
    await page.getByRole('button', { name: 'Set a password' }).click();
    await page.getByLabel('New password').fill('a password of mine');
    await fine(page);
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.getByText('Your password is saved.')).toBeVisible();
    await page.getByRole('button', { name: 'Disconnect Google' }).click();
    await expect(page.getByText('Google is disconnected.')).toBeVisible();

    await signOut(page);
    await page.goto(`/invite/${token}`);
    await expect(page.getByRole('heading', { name: 'This invitation is over' })).toBeVisible();
  });

  test('who joins with Spotify picks their artists from there', async ({ page, user }) => {
    const { token } = await createInvite(user.id, now());
    const name = `${user.username}-guest`;
    await fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name, follows: ['Glass Cathedral'] }) });
    await page.goto(`/invite/${token}`);
    await page.getByLabel('What should others call you?').fill(name);
    await page.getByRole('button', { name: 'Continue with Spotify' }).click();
    await agree(page, 'Spotify', name);
    await expect(page).toHaveURL('/artists/spotify');
    await page.getByRole('button', { name: 'Artists I follow' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'Glass Cathedral' })).toBeVisible();
    await page.goto('/settings?tab=spotify');
    await expect(page.getByText(`Connected: ${name}`)).toBeVisible();
  });
});

test("somebody else's account is not connected, and an invitation makes nobody a second profile", async ({ page, user }) => {
  const other = await prisma.user.create({ data: { username: `${user.username}-other`, hashedPassword: '', createdAt: now(), updatedAt: now() } });
  await prisma.identity.create({ data: { userId: other.id, provider: 'google', subject: `sub-${other.username}`, name: 'x', createdAt: now() } });
  await prisma.identity.create({ data: { userId: other.id, provider: 'spotify', subject: `acc-${other.username}`, name: 'x', createdAt: now() } });
  for (const provider of ['Google', 'Spotify'] as const) {
    await page.goto('/settings?tab=account');
    await page.getByRole('link', { name: `Connect ${provider}` }).click();
    await agree(page, provider, other.username);
    await expect(page.getByText(`This ${provider} account signs in as somebody else here.`)).toBeVisible();
  }
  expect(await prisma.identity.count({ where: { userId: user.id } })).toBe(0);
  const { token } = await createInvite(other.id, now());
  await page.goto(`/invite/${token}`);
  await expect(page.getByRole('heading', { name: 'You are signed in already' })).toBeVisible();
  await page.goto(`/api/google/connect?invite=${token}&username=${user.username}-second`);
  await expect(page.getByRole('heading', { name: 'You are signed in already' })).toBeVisible();
});

test('a password is changed by whoever knows it', async ({ page, user, allowErrors }) => {
  allowErrors(/400/);
  await page.goto('/settings?tab=account');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByLabel('Current password').fill('not it');
  await page.getByLabel('New password').fill('a password of mine');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByText('That is not your current password')).toBeVisible();
  await page.getByLabel('Current password').fill(user.password);
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByText('Your password is saved.')).toBeVisible();
  await signOut(page);
  await page.goto('/login');
  await withPassword(page, { ...user, password: 'a password of mine' });
  await expect(page).toHaveURL('/');
});

test.describe('an admin', () => {
  test.use({ role: 'ADMIN' });

  test('makes a link for somebody and takes it back', async ({ page, user }) => {
    await page.goto('/admin/users');
    await page.getByRole('button', { name: 'Create an invitation link' }).click();
    const url = await page.getByLabel('Your new link').inputValue();
    expect(url).toMatch(/^http:\/\/localhost:\d+\/invite\/[\w-]{43}$/);
    await fine(page);
    const mine = page.getByRole('listitem').filter({ hasText: `By ${user.username}, works until` });
    await expect(mine).toHaveCount(1);
    const path = new URL(url).pathname;
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'You are signed in already' })).toBeVisible();
    await page.goto('/admin/users');
    await expect(page.getByLabel('Your new link')).toHaveCount(0);
    await mine.getByRole('button', { name: 'Take back' }).click();
    await expect(mine).toHaveCount(0);
    await signOut(page);
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'This invitation is over' })).toBeVisible();
  });
});

test('only an admin makes invitations', async ({ page }) => {
  expect((await page.request.post('/api/admin/invites')).status()).toBe(403);
});
