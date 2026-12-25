/**
 * Settings → Backup: the copy on Google Drive (#326), switched on, chosen for the import, switched off. Google,
 * with the page where people agree, is tests/fake-google.ts; an account there is named after the test's user, so
 * each test has a Drive of its own. When a copy is made and which stay: tests/drive-backup.test.ts.
 */
import { createHash } from 'crypto';
import type { Page } from '@playwright/test';
import { openToken } from '@/lib/driveBackup/copy';
import { connectDrive } from './connected';
import { concertId, expect, lightInTheDark, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';

const TAB = '/settings?tab=backup';
const google = process.env.GOOGLE_ACCOUNTS_URL!;
const trouble = (page: Page, user: Account, what: 'off' | 'down' | 'full' | 'ended' | '') => page.request.post(`${google}/test?account=${user.username}&trouble=${what}`);
/** The copies on their Drive, without the folder. */
const there = async (page: Page, user: Account): Promise<{ id: string; name: string }[]> =>
  (await (await page.request.get(`${google}/test/drive?account=${user.username}`)).json()).filter((f: { parent: string | null }) => f.parent !== null);
/** A copy that another server has put there, that many days ago. */
async function copyFrom(page: Page, user: Account, server: string, daysAgo: number, text: string) {
  const key = openToken((await prisma.driveBackup.findUniqueOrThrow({ where: { userId: user.id } })).refreshToken)!;
  const content = Buffer.from(text);
  const begun = await page.request.post(`${google}/upload/drive/v3/files?uploadType=resumable`, {
    headers: { Authorization: `Bearer access-${key}`, 'X-Upload-Content-Length': String(content.length) },
    data: {
      name: 'concert-tracker.json', mimeType: 'application/json', createdTime: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
      appProperties: { server, user: '1', sum: `${daysAgo}`, md5: createHash('md5').update(content).digest('hex') },
    },
  });
  await page.request.put(begun.headers().location, { data: content });
}
const section = (page: Page) => page.getByRole('region', { name: 'A copy on your Google Drive' });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await lightInTheDark(page)).toEqual([]);
  expect(await sideways(page)).toBe(0);
};

test('it is switched on, and the first copy is there', async ({ page, user }) => {
  await page.goto(TAB);
  await expect(section(page).getByText('It sees only those it has made, none of your others.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a copy from Google Drive' })).toHaveCount(0);
  await fine(page);

  // The box on Google's page left empty
  await section(page).getByRole('link', { name: 'Switch it on' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByLabel('Put files on your Drive').uncheck();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(section(page).getByRole('alert')).toContainText('that box was left empty');
  await expect(page).toHaveURL(TAB); // it isn't said again
  expect(await prisma.driveBackup.count({ where: { userId: user.id } })).toBe(0);

  await section(page).getByRole('link', { name: 'Switch it on' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(section(page).getByRole('status')).toHaveText('Your backup is on your Google Drive now.');
  await expect(section(page).getByText(`On: ${user.username}@example.com`)).toBeVisible();
  await expect(section(page).getByText(/^Last copy: \d+ \w+ \d{4}/)).toBeVisible();
  expect((await there(page, user)).map((f) => f.name)).toEqual([expect.stringMatching(/^concert-tracker-\d{4}-\d\d-\d\d\.json$/)]);
  await fine(page);
  await page.goto('/settings?tab=account');
  await expect(page.getByText('Your backup is copied to its Google Drive.')).toBeVisible();
});

test('a copy is chosen, shown and imported', async ({ page, user, allowErrors }) => {
  const wien = await concertId('Ashen Meridian', 'Wien');
  await prisma.userConcert.deleteMany({ where: { userId: user.id, concertId: wien } });
  await prisma.userConcert.create({ data: { userId: user.id, concertId: wien, status: 'GOING', notes: 'Hotel at the station', createdAt: 1000, updatedAt: 1000 } });
  await connectDrive(page, user);
  await prisma.userConcert.deleteMany({ where: { userId: user.id, concertId: wien } });
  await copyFrom(page, user, 'https://old.example', 40, 'damaged');

  await page.goto(TAB);
  await page.getByRole('button', { name: 'Choose a copy from Google Drive' }).click();
  const list = page.getByRole('list', { name: 'Copies on Google Drive' });
  await expect(list.getByRole('button')).toHaveText([/KB$/, /from old\.example · 1 KB$/]);
  await expect(page.getByRole('link', { name: 'Open the folder on Google Drive' })).toHaveAttribute('href', new RegExp(`^https://drive\\.google\\.com/drive/folders/file-\\d+\\?authuser=${user.username}%40example\\.com$`));
  await fine(page);
  allowErrors(/400/);
  await list.getByRole('button').last().click();
  await expect(page.getByRole('alert').filter({ hasText: 'This is no backup from this app' })).toBeVisible();
  await list.getByRole('button').first().click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expect(page.getByText(/^What the copy of .* would do:$/)).toBeVisible();
  await expect(page.locator('dl > div').filter({ hasText: 'Marks and notes' }).locator('dd')).toHaveText('1 added');
  await expect(list).toHaveCount(0);
  await fine(page);
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Imported.' })).toBeVisible();
  expect(await prisma.userConcert.findUnique({ where: { userId_concertId: { userId: user.id, concertId: wien } }, select: { status: true, notes: true } })).toEqual({ status: 'GOING', notes: 'Hotel at the station' });
});

test('something has changed: a copy now, and off again', async ({ page, user }) => {
  await connectDrive(page, user);
  const [first] = await there(page, user);
  await page.goto(TAB);
  await prisma.userConcert.updateMany({ where: { userId: user.id }, data: { notes: 'Ask Ana' } });
  await section(page).getByRole('button', { name: 'Copy now' }).click();
  // The last one of the day stays
  await expect.poll(() => there(page, user).then((files) => files.map((f) => f.id === first.id))).toEqual([false]);
  await expect(section(page).getByRole('button', { name: 'Copy now' })).toBeEnabled();

  await section(page).getByRole('button', { name: 'Switch it off' }).click();
  await expect(section(page).getByRole('status')).toHaveText('It is switched off. The copies stay on your Google Drive.');
  expect((await there(page, user)).length).toBe(1);
  await fine(page);

  await section(page).getByRole('link', { name: 'Switch it on' }).click();
  await page.getByRole('button', { name: 'Continue' }).click(); // Google knows the account
  await expect(section(page).getByRole('status')).toContainText('There are copies on your Google Drive from before.');
  await expect(section(page).getByText(/The next one is made after/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a copy from Google Drive' })).toBeVisible();
  await fine(page);
});

test('when it does not work, the page says so', async ({ page, user, allowErrors }) => {
  await connectDrive(page, user);
  await prisma.userConcert.updateMany({ where: { userId: user.id }, data: { notes: 'Ask Rui' } });
  await trouble(page, user, 'full');
  await page.goto(TAB);
  await section(page).getByRole('button', { name: 'Copy now' }).click();
  await expect(section(page).getByRole('alert')).toContainText('your Google Drive is full');
  await fine(page);

  await trouble(page, user, 'down');
  allowErrors(/409/);
  await page.getByRole('button', { name: 'Choose a copy from Google Drive' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "Google Drive didn't answer as it should" })).toBeVisible();

  await trouble(page, user, 'ended');
  await section(page).getByRole('button', { name: 'Copy now' }).click();
  await expect(section(page).getByRole('alert')).toContainText('The permission is over');
  await expect(section(page).getByRole('link', { name: 'Allow it again' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a copy from Google Drive' })).toHaveCount(0);
  await fine(page);
});

test('while the first copy is still on its way, it says that', async ({ page, user }) => {
  let busy = true;
  await page.route('**/api/settings/backup/drive', async (route) => {
    const answer = await route.fetch();
    const state = await answer.json();
    await route.fulfill({ response: answer, json: { ...state, drive: state.drive && { ...state.drive, busy } } });
  });
  await page.goto(TAB);
  await section(page).getByRole('link', { name: 'Switch it on' }).click();
  await page.getByLabel('Account').fill(user.username);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(section(page).getByRole('button', { name: 'Copying…' })).toBeDisabled();
  const done = section(page).getByText('Your backup is on your Google Drive now.');
  await expect(done).toHaveCount(0);
  busy = false;
  await expect(done).toBeVisible();
  await expect(section(page).getByRole('button', { name: 'Copy now' })).toBeEnabled();
});

test('disconnecting Google ends it, too, and the copies stay', async ({ page, user }) => {
  await connectDrive(page, user);
  await page.goto('/settings?tab=account');
  await page.getByRole('button', { name: 'Disconnect Google' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The copies of your backup stay on your Google Drive, and no new ones are made.' })).toBeVisible();
  expect(await prisma.driveBackup.count({ where: { userId: user.id } })).toBe(0);
  expect(await there(page, user)).toHaveLength(1);
});

test.describe('for an admin', () => {
  test.use({ role: 'ADMIN' });
  test('a server without an app at Google says so, and offers nothing', async ({ page }) => {
    await page.route('**/api/settings/backup/drive', async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...(await answer.json()), available: false } });
    });
    await page.goto(TAB);
    await expect(section(page).getByText("Google isn't set up on this server.")).toBeVisible();
    await expect(section(page).getByRole('link', { name: "Enter the app's ID and secret" })).toHaveAttribute('href', '/admin/settings');
    await expect(section(page).getByRole('link', { name: 'Switch it on' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Choose a file' })).toBeVisible();
    await fine(page);
  });
});

test('the message about it leads to the settings', async ({ page, user }) => {
  await prisma.notification.create({ data: { userId: user.id, type: 'BACKUP', message: "Google Drive is no longer connected: your backup isn't copied there any more. Connect it again in the settings.", createdAt: Math.floor(Date.now() / 1000) } });
  await page.goto('/notifications');
  await page.getByText('Google Drive is no longer connected').click();
  await expect(page).toHaveURL(TAB);
  await expect(section(page)).toBeVisible();
});
