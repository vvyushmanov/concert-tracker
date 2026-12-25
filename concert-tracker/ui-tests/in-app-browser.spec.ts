/**
 * An invitation opened in a messenger (#360): the page says to open it in the real browser, before Google
 * refuses. The user agents themselves are in tests/embedded-browser.test.ts.
 */
import { createInvite } from '../lib/invites';
import { expect, noSeriousProblems, sideways, test } from './fixtures';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP4A.250205.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';
const SAFARI = `${IPHONE} Version/18.5 Mobile/15E148 Safari/604.1`;
const CHROME = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const now = () => Math.floor(Date.now() / 1000);

const INSIDE = [
  { app: 'Telegram', on: 'an iPhone', userAgent: SAFARI, telegram: true, open: 'Safari' },
  { app: 'Telegram', on: 'Android', userAgent: CHROME, telegram: true, open: 'Chrome' },
  { app: 'Instagram', on: 'an iPhone', userAgent: `${IPHONE} Mobile/22F76 Instagram 393.1.0.36.70 (iPhone15,3; iOS 18_5; en_US; en; scale=3.00; 1290x2796; IABMV/1; 776538208) Safari/604.1`, open: 'Safari' },
  { app: 'Instagram', on: 'Android', userAgent: `${ANDROID} Instagram 390.0.0.43.81 Android (35/15; 420dpi; 1080x2400; Google/google; Pixel 8; shiba; shiba; en_US; 772221111)`, open: 'Chrome' },
  { app: 'Facebook', on: 'an iPhone', userAgent: `${IPHONE} Mobile/22F76 [FBAN/FBIOS;FBAV/520.0.0.38.101;FBDV/iPhone15,3;FBMD/iPhone;FBSN/iOS;FBSV/18.5;FBLC/en_US;IABMV/1]`, open: 'Safari' },
  { app: 'Facebook', on: 'Android', userAgent: `${ANDROID} [FB_IAB/FB4A;FBAV/520.0.0.44.99;IABMV/1;]`, open: 'Chrome' },
  { app: 'another app', on: 'an iPhone', userAgent: `${IPHONE} Mobile/15E148`, open: 'Safari' },
];

for (const { app, on, userAgent, telegram, open } of INSIDE) {
  test.describe(`${app} on ${on}`, () => {
    test.use({ userAgent, signedIn: false });
    test('says to open the invitation and the sign-in in the real browser', async ({ page, user }) => {
      // Telegram's browser looks like an ordinary one, but for what it gives its pages
      if (telegram) await page.addInitScript(() => Object.assign(window, { TelegramWebviewProxy: { postEvent() {} } }));
      const { token } = await createInvite(user.id, now());
      for (const path of [`/invite/${token}`, '/login']) {
        await page.goto(path);
        const hint = page.getByRole('region', { name: `Open this page in ${open}` });
        await expect(hint).toContainText(`You see it inside ${app}, and Google usually refuses to sign anybody in there.`);
        // A hint, not a wall: the way in is still there
        await expect(page.getByText('Continue with Google')).toBeEnabled();
      }
    });
  });
}

for (const [name, userAgent] of [['Safari', SAFARI], ['Chrome', CHROME]]) {
  test.describe(name, () => {
    test.use({ userAgent, signedIn: false });
    test('nothing is said in an ordinary browser', async ({ page, user }) => {
      const { token } = await createInvite(user.id, now());
      for (const path of [`/invite/${token}`, '/login']) {
        await page.goto(path);
        await expect(page.getByText('Continue with Google')).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expect(page.getByText('Open this page in')).toHaveCount(0);
      }
    });
  });
}

test.describe('the address', () => {
  test.use({ userAgent: INSIDE[2].userAgent, signedIn: false });

  test('is copied, without what an attempt that failed left in it', async ({ page, user }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => void Object.assign(window, { copied: text }) } }));
    const { token } = await createInvite(user.id, now());
    await page.goto(`/invite/${token}?problem=declined&with=google`);
    await noSeriousProblems(page);
    expect(await sideways(page)).toBe(0);
    await page.getByRole('button', { name: 'Copy the address' }).click();
    await expect(page.getByText('Copied. Now paste it in Safari.')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(`${new URL(page.url()).origin}/invite/${token}`);
  });

  for (const [how, refuse] of [['has no clipboard', false], ['refuses it', true]] as const) test(`is selected where an app ${how}`, async ({ page, user }) => {
    await page.addInitScript((refuse) => Object.defineProperty(navigator, 'clipboard', { value: refuse ? { writeText: () => new Promise((_, no) => setTimeout(() => no(new Error('no')), 50)) } : undefined }), refuse);
    const { token } = await createInvite(user.id, now());
    await page.goto(`/invite/${token}`);
    await page.getByRole('button', { name: 'Copy the address' }).click();
    await expect(page.getByText('The address is selected. Copy it by hand.')).toBeVisible();
    await expect(page.getByLabel('The address of this page')).toHaveValue(new RegExp(`/invite/${token}$`));
    const selected = () => page.evaluate(() => {
      const field = document.activeElement as HTMLInputElement;
      return field.value?.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
    });
    await expect.poll(selected).toMatch(new RegExp(`/invite/${token}$`));
    await page.getByRole('button', { name: 'Copy the address' }).click(); // and again
    await expect.poll(selected).toMatch(new RegExp(`/invite/${token}$`));
    await noSeriousProblems(page);
  });
});
