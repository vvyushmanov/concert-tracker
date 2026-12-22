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

  test('the admin pages are closed to a user', async ({ page }) => {
    await page.goto('/admin/settings');
    await expect(page).toHaveURL('/');
  });
});
