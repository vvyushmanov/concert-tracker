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

test('without a session every API route answers 401, and every page leads to the sign-in', async ({ request }) => {
  const id = await concertId('Ashen Meridian', 'Wien');
  const ask = (method: string, url: string) => request.fetch(url, { method, maxRedirects: 0, ...(method !== 'GET' && { data: {} }) });
  for (const [method, url] of [
    ['GET', `/api/concerts/${id}`],
    ['GET', `/api/concerts/${id}.0`],
    ['PATCH', `/api/concerts/${id}`],
    ['GET', `/api/concerts/${id}.0/calendar`],
    ['GET', '/api/artists/search?q=a.b'],
    ['GET', '/api/stats'],
    ['PATCH', '/api/settings/user'],
    ['PUT', '/api/settings/trips'],
    ['POST', '/api/user-artists'],
    ['DELETE', '/api/user-artists?artistId=1'],
    ['PATCH', '/api/hints'],
    ['POST', '/api/visits/seen'],
    ['GET', '/api/settings/global'],
    ['GET', '/api/admin/users'],
    ['GET', '/api/google/connect.x'],
    ['GET', '/api/nothing/here.json'],
  ]) {
    const answer = await ask(method, url);
    expect(answer.status(), `${method} ${url}`).toBe(401);
    expect(await answer.json(), `${method} ${url}`).toEqual({ error: 'Your session is over. Sign in again.' });
  }
  for (const url of ['/', `/concerts/${id}`, `/concerts/${id}.0`, '/artists/1.0', '/countries/a.b', '/admin/users']) {
    const answer = await ask('GET', url);
    expect(answer.status(), url).toBe(307);
    expect(answer.headers().location, url).toContain(`/login?callbackUrl=${encodeURIComponent(url)}`);
  }
});

test('what begins a session, and what has a token of its own, is open without one', async ({ request }) => {
  const ask = (url: string) => request.get(url, { maxRedirects: 0 });
  const login = await ask('/login'); // what the probes ask for, too
  expect(login.status()).toBe(200);
  expect((await ask((await login.text()).match(/\/_next\/static\/[^"]+?\.css/)![0])).status()).toBe(200);
  expect((await ask('/_next/image?url=nothing&w=1&q=1')).status()).toBe(400); // its own no
  expect(await (await ask('/api/auth/csrf')).json()).toHaveProperty('csrfToken');
  expect((await ask('/invite/nobody-has-this')).status()).toBe(200);
  for (const way of ['/api/google/connect', '/api/google/callback', '/api/spotify/connect', '/api/spotify/callback']) {
    const answer = await ask(way);
    expect(answer.status(), way).toBeGreaterThanOrEqual(302);
    expect(answer.status(), way).toBeLessThan(400);
    expect(answer.headers().location, way).not.toContain(encodeURIComponent(way));
  }
  for (const url of ['/api/ingest/status', '/api/ingest/countries']) expect(await (await ask(url)).json(), url).toEqual({ error: 'Unauthorized' });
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
    const session = async (url: string, accept = '*/*') =>
      (await page.request.get(url, { headers: { accept } })).headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith('authjs.session-token='));
    expect(await session('/', 'text/html,application/xhtml+xml,*/*;q=0.8')).toHaveLength(1);
    expect(await session('/')).toEqual([]);
    expect(await session('/api/notifications')).toEqual([]);
    // What a tab asks for when the user returns to it.
    expect(await session('/api/auth/session')).toHaveLength(1);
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
    for (const url of ['/api/settings/global', '/api/settings/audit', '/api/admin/users']) {
      expect((await page.request.get(url, { maxRedirects: 0 })).status(), url).toBe(403);
    }
  });
});
