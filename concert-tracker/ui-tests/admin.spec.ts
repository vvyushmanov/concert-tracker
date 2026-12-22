import { expect, prisma, test } from './fixtures';

test.use({ role: 'ADMIN' });

test('a flight key is saved in the settings and says how much was used', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one set of global settings: the two screens would write over each other');
  await page.goto('/admin/settings');
  const key = page.getByLabel(/^IGNAV API KEY/);
  await expect(key).toHaveValue('');
  await key.fill('made-up-key');
  await page.getByRole('button', { name: 'Save Global Settings' }).click();
  await expect(page.getByText(/saved|updated/i).first()).toBeVisible();
  await page.reload();
  await expect(key).toHaveValue('made-up-key');
  await expect(page.getByText('Requests used: 0 of 40 today, 0 of 300 in 30 days')).toBeVisible();
  await prisma.setting.updateMany({ where: { key: 'IGNAV_API_KEY' }, data: { value: '' } });
});
