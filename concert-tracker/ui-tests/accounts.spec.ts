/**
 * Signing in with Google and Spotify, connecting them, and joining by an invitation (#196). The
 * providers, with the pages where people agree, are tests/fake-google.ts and tests/fake-spotify.ts.
 */
import type { Page } from '@playwright/test';
import { createInvite, MAX_OPEN_INVITES } from '../lib/invites';
import { SCOPES } from '../lib/spotify/account';
import { concertId, expect, fewUsers, lightInTheDark, noSeriousProblems, panel, prisma, sideways, test, type Account } from './fixtures';

const now = () => Math.floor(Date.now() / 1000);
type Provider = 'Google' | 'Spotify';
/** On the provider's own page. */
async function agree(page: Page, provider: Provider, account: string) {
  await expect(page.getByRole('heading', { name: provider === 'Google' ? 'Choose an account' : /^Allow / })).toBeVisible();
  await page.getByLabel('Account').fill(account);
  await page.getByRole('button', { name: provider === 'Google' ? 'Continue' : 'Agree' }).click();
}
const goOn = (page: Page, provider: Provider) => page.getByRole('link', { name: `Continue with ${provider}` }).click();
/** Without the menu: what matters is that the session is gone. Off the page first: each late answer to it would renew the session. */
async function signOut(page: Page) {
  await page.goto('about:blank');
  await page.context().clearCookies();
}
async function withPassword(page: Page, user: Account) {
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
/** What people could join with on another server. */
const serverWith = (page: Page, providers: string[]) => page.route(/\/api\/invites/, (route) => route.fulfill({ json: { invites: [], providers } }));
const whoIsHere = async (page: Page) => (await (await page.request.get('/api/auth/session')).json())?.user?.username;
const connect = (user: Account, provider: 'google' | 'spotify', name = user.username) =>
  prisma.identity.create({ data: { userId: user.id, provider, subject: `${provider === 'google' ? 'sub' : 'acc'}-${name}`, name, createdAt: now() } });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

test('Google is connected in the settings', async ({ page, user }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(page.getByText('You have one.')).toBeVisible();
  await page.getByRole('link', { name: 'Connect Google' }).click();
  await agree(page, 'Google', user.username);
  await expect(page.getByRole('status').filter({ hasText: 'Google is connected. You can sign in with it from now on.' })).toBeVisible();
  await expect(page.getByText(`Connected: ${user.username}@example.com`)).toBeVisible();
  await expect(page).toHaveURL('/settings?tab=account'); // it isn't said again
  // The account the next test signs in with
  expect(await prisma.identity.findMany({ where: { userId: user.id }, select: { provider: true, subject: true } }))
    .toEqual([{ provider: 'google', subject: `sub-${user.username}` }]);
  await fine(page);
});

test('who signs in with Google gets the page they wanted', async ({ page, user }) => {
  await connect(user, 'google');
  await signOut(page);
  const id = await concertId('Ashen Meridian', 'Wien');
  await page.goto(`/?concert=${id}`);
  await goOn(page, 'Google');
  await agree(page, 'Google', user.username);
  await expect(page).toHaveURL(`/?concert=${id}`);
  await expect(panel(page).getByRole('heading', { name: 'Ashen Meridian' })).toBeVisible();
  expect(await whoIsHere(page)).toBe(user.username);
});

test('Google is disconnected in the settings', async ({ page, user }) => {
  await connect(user, 'google');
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

/** Spotify, connected before it signed anybody in. As such a connection is stored: whose account it is was not asked then. */
async function connectedBefore(user: Account) {
  const at = now() - 3600;
  await prisma.spotifyAccount.create({ data: { userId: user.id, name: user.username, refreshToken: 'x', scopes: SCOPES, connectedAt: at, nextAt: at + 86_400, checkedAt: at, createdAt: at, updatedAt: at } });
}
const CONNECT_AGAIN = 'Connect again to sign in with Spotify: you connected it before that was possible.';

test('Spotify, connected before it signed anybody in, does not sign in, and the settings say why', async ({ page, user }) => {
  await connectedBefore(user);
  await signOut(page);
  await page.goto('/login');
  await goOn(page, 'Spotify');
  await agree(page, 'Spotify', user.username);
  await expect(page.getByRole('alert').filter({ hasText: 'Nobody here has connected this Spotify account yet.' })).toBeVisible();
  await withPassword(page, user);
  await expect(page).toHaveURL('/settings?tab=spotify');
  await expect(page.getByText(CONNECT_AGAIN)).toBeVisible();
  await expect(page.getByText('Once connected, you can also sign in with it.')).toHaveCount(0);
  await fine(page);
});

test('connected once more, it signs in', async ({ page, user }) => {
  await connectedBefore(user);
  await page.goto('/settings?tab=spotify');
  const why = page.getByText(CONNECT_AGAIN);
  await expect(why).toBeVisible();
  await page.getByRole('link', { name: 'Connect again' }).click();
  await agree(page, 'Spotify', user.username);
  await expect(page.getByRole('status').filter({ hasText: 'Spotify is connected.' })).toBeVisible();
  await expect(why).toHaveCount(0);
  await signOut(page);
  await page.goto('/login');
  await goOn(page, 'Spotify');
  await agree(page, 'Spotify', user.username);
  await expect(page).toHaveURL('/');
  expect(await whoIsHere(page)).toBe(user.username);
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
    await expect(page.getByText("Spotify works only for the few people this server's owner has put on a list there. Google works for everybody.")).toBeVisible();
    await page.getByLabel('What should others call you?').fill(user.username);
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByText('Somebody has this name already. Pick another one.')).toBeVisible();
    await expect(page.getByLabel('What should others call you?')).toHaveValue(user.username);
    await page.getByLabel('What should others call you?').fill(name);
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await agree(page, 'Google', name);
    await expect(page).toHaveURL('/welcome');
    expect(await whoIsHere(page)).toBe(name);

    // They begin with their friend's countries, and take off what they don't want
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
    const countries = page.getByRole('region', { name: 'Countries' });
    const listed = (username: string) => prisma.userActiveCountry.count({ where: { user: { username } } });
    const before = await listed(user.username);
    await expect(countries.getByRole('button', { pressed: true })).toHaveCount(before);
    const germany = countries.getByRole('button', { name: 'Germany' });
    await germany.click();
    await expect(page.getByText('Germany is off your list.')).toBeVisible();
    await expect(germany).toHaveAttribute('aria-pressed', 'false');
    expect([await listed(name), await listed(user.username)]).toEqual([before - 1, before]);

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

  test('who joins with Spotify picks their artists from there', async ({ page, user, allowErrors }) => {
    allowErrors(/409/);
    const { token } = await createInvite(user.id, now());
    const name = `${user.username}-guest`;
    await fetch(`${process.env.SPOTIFY_API_URL}/account`, { method: 'POST', body: JSON.stringify({ name, follows: ['Glass Cathedral'] }) });
    await page.goto(`/invite/${token}`);
    await page.getByLabel('What should others call you?').fill(name);
    await page.getByRole('button', { name: 'Continue with Spotify' }).click();
    await agree(page, 'Spotify', name);
    await expect(page).toHaveURL('/welcome');
    // The setup has them there already
    for (const title of ['Where do you live?', 'Where would you go to a concert?']) {
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await page.getByRole('button', { name: /^(Skip|Next)$/ }).click();
    }
    const theirs = page.getByRole('region', { name: /you don't follow yet$/ });
    await expect(theirs.getByRole('listitem').filter({ hasText: 'Glass Cathedral' })).toBeVisible();
    await page.goto('/settings?tab=spotify');
    await expect(page.getByText(`Connected: ${name}`)).toBeVisible();

    // Their only way in
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.getByRole('group', { name: 'Disconnect Spotify' }).getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(page.getByText('This is your only way to sign in.')).toBeVisible();
    await expect(page.getByText(`Connected: ${name}`)).toBeVisible();
    await page.reload();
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
    await fewUsers(page, user);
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

  test("sees and takes back everybody's links, but only on the Users page", async ({ page, user }) => {
    const other = await prisma.user.create({ data: { username: `${user.username}-other`, hashedPassword: '', createdAt: now(), updatedAt: now() } });
    const { id } = await createInvite(other.id, now());
    const theirs = page.getByRole('listitem').filter({ hasText: `By ${other.username}, works until` });
    await page.goto('/friends');
    await expect(page.getByRole('button', { name: 'Create an invitation link' })).toBeEnabled(); // the list has come
    await expect(page.getByRole('button', { name: 'Take back' })).toHaveCount(0);
    await page.goto('/admin/users');
    await expect(theirs).toHaveCount(1);
    await theirs.getByRole('button', { name: 'Take back' }).click();
    await expect(theirs).toHaveCount(0);
    expect(await prisma.invite.count({ where: { id } })).toBe(0);
  });

  test('reads with what one can join before the list of links has come', async ({ page }) => {
    await page.route(/\/api\/invites/, () => {}); // never answered
    await page.goto('/admin/users');
    await expect(page.getByText('Spotify works too, for the few people on the list of your Spotify app.')).toBeVisible();
  });

  test('copies the new link, which outlives an older one taken back', async ({ page, context, user }) => {
    const older = await createInvite(user.id, now() - 86_400); // works until a day before the new one
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/admin/users');
    await page.getByRole('button', { name: 'Create an invitation link' }).click();
    const link = page.getByLabel('Your new link');
    const url = await link.inputValue();
    await page.getByRole('button', { name: 'Copy' }).click();
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

    // The newest is on top
    const mine = page.getByRole('listitem').filter({ hasText: `By ${user.username}, works until` });
    await expect(mine).toHaveCount(2);
    await mine.last().getByRole('button', { name: 'Take back' }).click();
    await expect(mine).toHaveCount(1);
    expect(await prisma.invite.count({ where: { id: older.id } })).toBe(0);
    await expect(link).toHaveValue(url);
    await mine.getByRole('button', { name: 'Take back' }).click();
    await expect(mine).toHaveCount(0);
    await expect(link).toHaveCount(0);
  });

  test('copies by hand where the browser has no clipboard', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await page.goto('/admin/users');
    await page.getByRole('button', { name: 'Create an invitation link' }).click();
    await page.getByRole('button', { name: 'Copy' }).click();
    await expect(page.getByText('The link is selected. Copy it by hand.')).toBeVisible();
    const [chosen, whole] = await page.getByLabel('Your new link').evaluate((e: HTMLInputElement) => [e.value.slice(e.selectionStart!, e.selectionEnd!), e.value]);
    expect(chosen).toBe(whole);
  });

  test('invites nobody to a server without Google and Spotify', async ({ page }) => {
    await serverWith(page, []);
    for (const path of ['/admin/users', '/friends']) {
      await page.goto(path);
      await expect(page.getByText('This server has no app at Google or Spotify yet, so nobody could join.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create an invitation link' })).toHaveCount(0);
    }
  });
});

test('who can be invited depends on what the server has', async ({ page }) => {
  const card = page.getByRole('region', { name: 'Invite somebody' });
  await serverWith(page, ['spotify']);
  await page.goto('/friends');
  await expect(card).toContainText('They join with their Spotify account');
  await expect(card).toContainText('only the few people whom this server’s owner has put on a list there');
  await serverWith(page, []); // nobody could join, and this user can't change that
  const asked = page.waitForResponse(/\/api\/invites/);
  await page.reload();
  await asked;
  await expect(page.getByRole('heading', { name: 'Add Friend' })).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('a link can be made although the list of them did not come', async ({ page, user, allowErrors }) => {
  allowErrors(/500|409/);
  await page.route(/\/api\/invites/, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500 }) : route.continue()));
  await page.goto('/friends');
  await expect(page.getByText("That didn't work. Try again.")).toBeVisible();
  await page.getByRole('button', { name: 'Create an invitation link' }).click();
  await expect(page.getByLabel('Your new link')).toHaveValue(/\/invite\//);

  // With ten of them, the refusal brings the list to take one back from
  for (let i = 1; i < MAX_OPEN_INVITES; i++) await createInvite(user.id, now());
  await page.reload();
  await expect(page.getByText("That didn't work. Try again.")).toBeVisible();
  await page.getByRole('button', { name: 'Create an invitation link' }).click();
  await expect(page.getByText('Take one back first.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take back' })).toHaveCount(MAX_OPEN_INVITES);
});

test('everybody invites from the Friends page, and has only their own links', async ({ page, user }) => {
  const other = await prisma.user.create({ data: { username: `${user.username}-other`, hashedPassword: '', createdAt: now(), updatedAt: now() } });
  const theirs = await createInvite(other.id, now());
  await page.goto('/friends');
  const card = page.getByRole('region', { name: 'Invite somebody' });
  await card.getByRole('button', { name: 'Create an invitation link' }).click();
  const mine = card.getByRole('listitem');
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText(/^Works until/);
  await fine(page);
  expect(await lightInTheDark(page)).toEqual([]);

  // Everybody's are for an admin, and nobody takes back somebody else's
  expect((await page.request.get('/api/invites?all=1')).status()).toBe(403);
  expect((await page.request.delete(`/api/invites?id=${theirs.id}`)).status()).toBe(200);
  expect(await prisma.invite.count({ where: { id: theirs.id } })).toBe(1);

  await mine.getByRole('button', { name: 'Take back' }).click();
  await expect(mine).toHaveCount(0);
  await expect(card.getByLabel('Your new link')).toHaveCount(0);
});

test('everybody has ten links at a time', async ({ page, user, allowErrors }) => {
  allowErrors(/409/);
  await page.goto('/friends');
  const card = page.getByRole('region', { name: 'Invite somebody' });
  await card.getByRole('button', { name: 'Create an invitation link' }).click();
  const url = await card.getByLabel('Your new link').inputValue();
  for (let i = 1; i < MAX_OPEN_INVITES; i++) await createInvite(user.id, now());
  await card.getByRole('button', { name: 'Create another link' }).click();
  await expect(card.getByRole('alert')).toHaveText('You have 10 links that nobody has used yet. Take one back first.');
  await expect(card.getByLabel('Your new link')).toHaveValue(url); // still good
});

test('who joins by a link from the Friends page is a friend at once', async ({ page, user }) => {
  await page.goto('/friends');
  const card = page.getByRole('region', { name: 'Invite somebody' });
  await card.getByRole('button', { name: 'Create an invitation link' }).click();
  const invitation = new URL(await card.getByLabel('Your new link').inputValue()).pathname;
  await signOut(page);
  await page.goto(invitation);
  await expect(page.getByRole('heading', { name: `${user.username} invites you` })).toBeVisible();
  await page.getByLabel('What should others call you?').fill(`${user.username}-guest`);
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await agree(page, 'Google', `${user.username}-guest`);
  await expect(page).toHaveURL('/welcome');
  await page.goto('/friends');
  await expect(page.getByRole('heading', { level: 3, name: user.username, exact: true })).toBeVisible();
});
