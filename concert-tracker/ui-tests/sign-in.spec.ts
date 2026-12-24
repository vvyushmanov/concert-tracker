import type { Page } from '@playwright/test';
import { concertId, expect, panel, test } from './fixtures';

test.use({ signedIn: false });

test('a shared link to a concert opens it after sign-in', async ({ page, user }) => {
  const id = await concertId('Ashen Meridian', 'Wien');
  await page.goto(`/?concert=${id}`);
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`/?concert=${id}`);
  await expect(panel(page).getByRole('heading', { name: 'Ashen Meridian' })).toBeVisible();
});

test('a wrong password is refused with a message', async ({ page, user, allowErrors }) => {
  allowErrors(/401/);
  await page.goto('/login');
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password').fill('not it');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid username or password')).toBeVisible();
  await expect(page).toHaveURL('/login');
});

/** Fills in the form and waits for the answer. */
async function tryToSignIn(page: Page, username: string, password: string) {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  const answer = page.waitForResponse((r) => r.url().includes('/api/auth/callback/credentials'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await answer;
}

test('after five wrong passwords the page says how long to wait', async ({ page, user, allowErrors }) => {
  allowErrors(/401/);
  await page.goto('/login');
  // The same for a name nobody has: the page doesn't give away who exists.
  for (const username of [user.username, `nobody-${user.username}`]) {
    for (let i = 0; i < 5; i++) {
      await tryToSignIn(page, username, 'not it');
      await expect(page.getByText('Invalid username or password')).toBeVisible();
    }
    // The right password too: a refusal says nothing about it.
    await tryToSignIn(page, username, user.password);
    await expect(page.getByText('Too many attempts. Wait 1 minute, then try again.')).toBeVisible();
    await expect(page).toHaveURL('/login');
  }
});

test('an address waits after 20 failures, whatever the names', async ({ request, user, isMobile }) => {
  test.skip(isMobile, 'nothing on the screen: once is enough');
  const { csrfToken } = await (await request.get('/api/auth/csrf')).json();
  const signIn = async (username: string, password: string) =>
    (await request.post('/api/auth/callback/credentials', { form: { csrfToken, username, password } })).url();
  for (let i = 0; i < 20; i++) expect(await signIn(`nobody-${i}-${user.username}`, 'not it')).toContain('code=credentials');
  expect(await signIn(user.username, user.password)).toContain('code=wait-1');
});

test('the scraper agent is not sent to the sign-in page', async ({ request }) => {
  // It has a token, not a session. The rest of the contract: tests/ingest-route.test.ts
  const post = (headers = {}) => request.post('/api/ingest', { headers, data: { not: 'a page' }, maxRedirects: 0 });
  expect((await post()).status()).toBe(401);
  expect((await post({ authorization: 'Bearer ui-tests-only' })).status()).toBe(400);
  expect((await request.get('/api/ingest/status', { maxRedirects: 0 })).status()).toBe(401);
});

test.describe('signed in', () => {
  test.use({ signedIn: true });

  test('logging out closes the app', async ({ page, isMobile }) => {
    await page.goto('/');
    await page.getByRole('button', { name: isMobile ? 'More' : /^Account: / }).click();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL('/login');
    await page.goto('/friends');
    await expect(page).toHaveURL(/\/login\?callbackUrl=%2Ffriends/);
  });

  test('only an opened page prolongs the session', async ({ page }) => {
    // An answer that is still on its way at a sign-out must not sign the user in again.
    const session = async (url: string, dest: string) =>
      (await page.request.get(url, { headers: { 'sec-fetch-dest': dest } })).headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith('authjs.session-token='));
    expect(await session('/', 'document')).toHaveLength(1);
    expect(await session('/', 'empty')).toEqual([]);
    expect(await session('/api/notifications', 'empty')).toEqual([]);
    // What a tab asks for when the user returns to it.
    expect(await session('/api/auth/session', 'empty')).toHaveLength(1);
  });

  test("somebody else's wrong passwords don't keep a user out", async ({ page, user, isMobile, playwright, baseURL }) => {
    const stranger = await playwright.request.newContext({ baseURL });
    const { csrfToken } = await (await stranger.get('/api/auth/csrf')).json();
    const guess = async () => (await stranger.post('/api/auth/callback/credentials', { form: { csrfToken, username: user.username, password: 'not it' } })).url();
    for (let i = 0; i < 5; i++) expect(await guess()).toContain('code=credentials');
    expect(await guess()).toContain('code=wait-1');
    await stranger.dispose();

    await page.goto('/');
    await page.getByRole('button', { name: isMobile ? 'More' : /^Account: / }).click();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL('/login');
    // This browser has signed in as the user before.
    await tryToSignIn(page, user.username, user.password);
    await expect(page).toHaveURL('/');
  });

  test('the admin pages are closed to a user', async ({ page }) => {
    await page.goto('/admin/settings');
    await expect(page).toHaveURL('/');
  });
});
