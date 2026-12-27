import { expect, fewUsers, noSeriousProblems, prisma, test } from './fixtures';

test.use({ role: 'ADMIN' });

// One set of global settings for everybody: a copy of this test at the same time would write over it.
const KEY = 'IGNAV_API_KEY';
const forget = () => prisma.setting.updateMany({ where: { key: KEY }, data: { value: '' } });

// The page saves all of them together
test.describe('one after the other', () => {
  test.describe.configure({ mode: 'default' });

  test('a flight key is saved in the settings and says how much was used', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
    await forget();
    try {
      await page.goto('/admin/settings');
      const key = page.getByLabel(/^IGNAV API KEY/);
      await expect(key).toHaveValue('');
      await key.fill('made-up-key');
      await page.getByRole('button', { name: 'Save Global Settings' }).click();
      await expect(page.getByText('Global settings saved successfully')).toBeVisible();
      await page.reload();
      await expect(key).toHaveValue('made-up-key');
      await expect(page.getByText('Requests used: 0 of 40 today, 0 of 300 in 30 days. To choose flights for trips: 0 of 90 today, 0 of 300 in 30 days. To compare other days: 0 of 60 today, 0 of 200 in 30 days')).toBeVisible();
      await expect(page.getByText('The regular flight searches are off on this server (FLIGHTS_JOB_ENABLED)').last()).toBeVisible();
      await expect(page.getByText('Choosing flights for trips is off on this server (FLIGHT_SEARCH_ENABLED)')).toBeVisible();
    } finally {
      await forget();
    }
  });

  test('the concert search is off, and an admin says what it does and may spend', async ({ page, allowErrors }, info) => {
    test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
    allowErrors(/400/);
    const limits = ['CONCERT_SEARCH_AT_ONCE', 'CONCERT_SEARCH_AT_ONCE_NEW_USER'];
    const stored = async () => (await prisma.setting.findMany({ where: { key: { in: ['CONCERT_SEARCH', 'CONCERT_SEARCH_MONTH_USD', ...limits] } }, orderBy: { key: 'asc' } })).map((s) => s.value).join();
    const save = () => page.getByRole('button', { name: 'Save Global Settings' }).click();
    await page.goto('/admin/settings');
    const [what, money] = [page.getByRole('combobox', { name: /^CONCERT SEARCH/ }), page.getByLabel(/^CONCERT SEARCH MONTH USD/)];
    const [atOnce, newUser] = [page.getByLabel(/^CONCERT SEARCH AT ONCE(?! NEW)/), page.getByLabel(/^CONCERT SEARCH AT ONCE NEW USER/)];
    await expect(what).toHaveValue('off');
    try {
      await money.fill('a lot');
      await save();
      await expect(page.getByText('CONCERT SEARCH MONTH USD is a number from 0 to 500')).toBeVisible();
      await money.fill('12.5');
      await atOnce.fill('7');
      await newUser.fill('30');
      await what.selectOption('Search, but only count what it finds');
      await save();
      await expect(page.getByText('Global settings saved successfully')).toBeVisible();
      expect(await stored()).toBe('keep,7,30,12.5');
      await page.reload();
      await expect(what).toHaveValue('keep');
      await expect(atOnce).toHaveValue('7');
      await expect(newUser).toHaveValue('30');
    } finally {
      await prisma.setting.updateMany({ where: { key: 'CONCERT_SEARCH' }, data: { value: 'off' } });
      await prisma.setting.deleteMany({ where: { key: { in: ['CONCERT_SEARCH_MONTH_USD', ...limits] } } });
    }
  });

  test('whose concerts come later is on the page, also when the month is used up', async ({ page, user }, info) => {
    test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
    const now = Math.floor(Date.now() / 1000);
    const name = `${user.username} Later`;
    const { id } = await prisma.artist.create({ data: { name, createdAt: now, updatedAt: now } });
    await prisma.userArtist.create({ data: { userId: user.id, artistId: id, createdAt: now, updatedAt: now } });
    const set = (key: string, value: string) => prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value, valueType: 'string', createdAt: 0, updatedAt: 0 } });
    const line = page.getByRole('status').filter({ hasText: name });
    try {
      await set('CONCERT_SEARCH_KEY', 'made-up');
      await set('CONCERT_SEARCH', 'store'); // no job runs here, so nobody is asked
      await page.goto('/artists');
      await expect(line).toHaveText(`Concerts of ${name} are looked for over the next days.`);
      await set('CONCERT_SEARCH_MONTH_USD', '0');
      await page.goto(`/artists/${id}`);
      const first = new Date();
      const next = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1)).toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' });
      await expect(line).toHaveText(`This month's searches are used up: concerts of ${name} are looked for from ${next} on.`);
      await expect(page.getByText('No concerts found for this artist.')).toHaveCount(0);
    } finally {
      await set('CONCERT_SEARCH', 'off');
      await set('CONCERT_SEARCH_KEY', '');
      await prisma.setting.deleteMany({ where: { key: 'CONCERT_SEARCH_MONTH_USD' } });
    }
  });

  test('an admin starts a search, and its page follows it', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
    const now = Math.floor(Date.now() / 1000);
    await prisma.jobRun.create({ data: { job: 'search', scope: 'at-once', startedBy: 'user', startedAt: now, finishedAt: now, outcome: 'FAILED', summary: '0 of 1 questions answered', error: 'Stopped: the key was refused.' } });
    await page.goto('/admin/search');
    await expect(page.getByText('Last search: none yet')).toBeVisible(); // whoever waits is asked about besides
    await expect(page.getByText('Stopped: the key was refused.')).toBeVisible();
    await expect(page.getByText('It needs a key and to be turned on, both in the global settings.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Search now' })).toHaveCount(0);
    expect((await page.request.post('/api/admin/search', { data: { most: 5 } })).status(), 'it is off').toBe(409);
    let asked: unknown;
    // Never the real one: that would ask the Claude API
    await page.route('**/api/admin/search', async (route) => {
      asked = route.request().postDataJSON();
      await prisma.jobRun.create({ data: { job: 'search', startedBy: 'user', startedAt: now, finishedAt: now, outcome: 'DONE', summary: '7 made-up artists asked about' } });
      await route.fulfill({ status: 202, json: { started: true } });
    });
    try {
      await prisma.setting.update({ where: { key: 'CONCERT_SEARCH' }, data: { value: 'keep' } });
      await prisma.setting.upsert({ where: { key: 'CONCERT_SEARCH_KEY' }, update: { value: 'made-up' }, create: { key: 'CONCERT_SEARCH_KEY', value: 'made-up', valueType: 'string', createdAt: 0, updatedAt: 0 } });
      await page.reload();
      await expect(page.getByText('Only counting')).toBeVisible();
      await expect(page.getByText(/^\$\d+\.\d\d of \$20\.00$/)).toBeVisible();
      await page.getByRole('spinbutton', { name: 'Artists' }).fill('7');
      await page.getByRole('button', { name: 'Search now' }).click();
      await expect(page.getByText('7 made-up artists asked about')).toBeVisible();
      expect(asked).toEqual({ most: 7 });
    } finally {
      await prisma.setting.updateMany({ where: { key: 'CONCERT_SEARCH' }, data: { value: 'off' } });
      await prisma.setting.updateMany({ where: { key: 'CONCERT_SEARCH_KEY' }, data: { value: '' } });
      await prisma.jobRun.deleteMany({ where: { job: 'search' } });
    }
  });
});

test('the settings list the keys in use, and none of what is gone is stored', async ({ page }) => {
  await page.goto('/admin/settings');
  await expect(page.locator('label[for$="_KEY"] > span:first-child, label[for$="_TOKEN"] > span:first-child, label[for*="_CLIENT_"] > span:first-child, label[for$="_CONTACT"] > span:first-child'))
    .toHaveText(['FANART API KEY', 'TRAVELPAYOUTS TOKEN', 'IGNAV API KEY', 'SPOTIFY CLIENT ID', 'SPOTIFY CLIENT SECRET', 'GOOGLE CLIENT ID', 'GOOGLE CLIENT SECRET', 'SETLISTFM API KEY', 'TRANSITOUS CONTACT', 'CONCERT SEARCH KEY']);
  await expect(page.getByText(/webshare|proxy/i)).toHaveCount(0);
  // A page opened before the update still sends the old ones.
  const gone = ['WEBSHARE_PROXY_URL', 'LASTFM_API_KEY'];
  for (const key of gone) {
    const saved = await page.request.patch('/api/settings/global', { data: [{ key, value: 'x', valueType: 'string' }] });
    expect(saved.status(), key).toBe(400);
  }
  expect(await prisma.setting.count({ where: { key: { in: gone } } })).toBe(0);
});

test('a contact for the timetables that is no address isn’t stored', async ({ page, allowErrors }) => {
  allowErrors(/400/);
  await page.goto('/admin/settings');
  await page.getByLabel(/^TRANSITOUS CONTACT/).fill('call me');
  await page.getByRole('button', { name: 'Save Global Settings' }).click();
  await expect(page.getByText('TRANSITOUS CONTACT is an address on the web, beginning with https://, or for mail')).toBeVisible();
  expect(await prisma.setting.count({ where: { key: 'TRANSITOUS_CONTACT', value: { not: '' } } })).toBe(0);
});

test('the audit log keeps what a deleted user did, under their name', async ({ page, user }) => {
  const stamps = { createdAt: 1_700_000_000, updatedAt: 1_700_000_000 };
  const gone = await prisma.user.create({ data: { username: `gone-${user.username}`, hashedPassword: '', role: 'ADMIN', ...stamps } });
  const key = `UI_GONE_${user.username}`;
  const entry = { userId: gone.id, key, oldValue: null, newValue: '40', createdAt: Math.floor(Date.now() / 1000) };
  // The second as the release before writes it: without the name
  await prisma.settingAuditLog.createMany({ data: [{ ...entry, username: gone.username }, entry] });
  const open = async () => {
    await page.goto('/admin/audit');
    await page.getByLabel('Filter by Setting Key').fill(key);
    await expect(page.getByRole('row').filter({ hasText: key })).toHaveCount(2);
    await expect(page.getByRole('row').filter({ hasText: gone.username })).toHaveCount(2);
  };
  await open();
  expect((await page.request.delete(`/api/admin/users/${gone.id}`)).status()).toBe(200);
  await open();
  await page.getByRole('row').filter({ hasText: key }).first().getByRole('button').click();
  await expect(page.getByText(`${gone.username} (deleted)`)).toBeVisible();
  // The deletion is an entry too, of who did it
  expect(await prisma.settingAuditLog.count({ where: { userId: user.id, username: user.username, newValue: 'DELETED' } })).toBe(1);
});

test('nobody takes the admin role from themselves', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 400/);
  await fewUsers(page, user);
  page.on('dialog', (d) => void d.accept());
  await page.goto('/admin/users');
  await page.getByRole('row').filter({ hasText: user.username }).getByRole('button', { name: 'Change to User' }).click();
  await expect(page.getByText('Cannot change your own role')).toBeVisible();
  expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('ADMIN');
});

test('who is no admin any more, or has no account any more, notices it at once', async ({ page, user, isMobile }) => {
  test.skip(isMobile, 'the same server');
  // No page is open while the user changes: what it still asks for would be refused, too.
  const answer = async (path: string) => {
    const response = await page.request.get(path, { maxRedirects: 0 });
    const to = response.headers().location;
    return to ? new URL(to, 'http://app').pathname : response.status();
  };
  expect(await answer('/admin/users')).toBe(200);
  await prisma.user.update({ where: { id: user.id }, data: { role: 'USER' } });
  expect(await answer('/api/admin/users'), 'an admin route').toBe(403);
  expect(await answer('/admin/users'), 'an admin page leads to the concerts').toBe('/');
  await prisma.user.delete({ where: { id: user.id } });
  expect(await answer('/api/notifications'), 'any other route').toBe(401);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Username')).toBeVisible();
});

test('an audit entry opens with the keyboard', async ({ page, user }) => {
  const name = `UI_TEST_${user.username}`;
  await prisma.settingAuditLog.create({ data: { userId: user.id, key: name, oldValue: null, newValue: '40', createdAt: Math.floor(Date.now() / 1000) } });
  await page.goto('/admin/audit');
  const filter = page.getByLabel('Filter by Setting Key');
  await filter.pressSequentially(name); // letter by letter: the field stays while the list loads
  await expect(filter).toHaveValue(name);
  await expect(page.getByRole('row')).toHaveCount(2); // the headings and the entry
  const entry = page.getByRole('row').filter({ hasText: name });
  await entry.getByRole('button').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Audit Log Details' })).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(2);
  await noSeriousProblems(page);
});

test('an admin ticks who is on the list at Spotify', async ({ page, user, allowErrors }) => {
  allowErrors(/500/);
  await fewUsers(page, user);
  await page.goto('/admin/users');
  const listed = page.getByRole('checkbox', { name: `${user.username} is on the list at Spotify` });
  await page.route(`**/api/admin/users/${user.id}`, (route) => route.fulfill({ status: 500 }), { times: 1 });
  await listed.click();
  await expect(page.getByText("Couldn't save. Try again.")).toBeVisible();
  await expect(listed).not.toBeChecked();
  await listed.check();
  await expect(page.getByText(`${user.username} is offered Spotify in the first steps`)).toBeVisible();
  await noSeriousProblems(page);
  await page.reload();
  await expect(listed).toBeChecked();
  await listed.uncheck();
  await expect(page.getByText(`${user.username} is not offered Spotify in the first steps any more`)).toBeVisible();
  expect(await prisma.userSetting.count({ where: { userId: user.id, key: 'SPOTIFY_LISTED' } })).toBe(0);
});
