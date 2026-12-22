import { expect, noSeriousProblems, prisma, test } from './fixtures';

test.use({ role: 'ADMIN' });

// One set of global settings for everybody: a copy of this test at the same time would write over it.
const KEY = 'IGNAV_API_KEY';
const forget = () => prisma.setting.updateMany({ where: { key: KEY }, data: { value: '' } });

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
    await expect(page.getByText('Requests used: 0 of 40 today, 0 of 300 in 30 days')).toBeVisible();
  } finally {
    await forget();
  }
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
