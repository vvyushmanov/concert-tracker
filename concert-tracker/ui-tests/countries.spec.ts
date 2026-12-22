import { expect, prisma, test } from './fixtures';

test('a user adds a country to their list by its code', async ({ page, allowErrors }) => {
  // The refusal below: the browser's word for it, and the page's
  allowErrors(/status of 400/);
  allowErrors(/unknown country 'Narnia'/);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Countries', exact: true }).click();
  const field = page.getByPlaceholder(/^Country name or ISO code/);

  await field.fill('Narnia');
  await field.press('Enter');
  await expect(page.getByText("unknown country 'Narnia'")).toBeVisible();

  // "Added …" only the first time: the countries are everybody's.
  await field.fill('is');
  await page.getByRole('button', { name: 'Add Country' }).click();
  await expect(page.getByText(/^(Added|Country) Iceland \(is\)/)).toBeVisible();
  await expect(field).toHaveValue('');

  await page.reload();
  await page.getByRole('button', { name: 'Countries', exact: true }).click();
  await page.getByPlaceholder('Search by name or code...').fill('iceland');
  await expect(page.getByText('Iceland', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deactivate' })).toHaveCount(1);
});

test.describe('an admin', () => {
  test.use({ role: 'ADMIN' });

  test('adds a country and deletes it again', async ({ page }, info) => {
    // One country per project: the two run at the same time on one database.
    const { name, code } = info.project.name === 'desktop' ? { name: 'Malta', code: 'mt' } : { name: 'Luxembourg', code: 'lu' };
    await prisma.country.deleteMany({ where: { code } }); // of a run that was cut off
    await page.goto('/admin/settings');
    await page.getByLabel('Add New Country').fill(code);
    await page.getByRole('button', { name: 'Add Country' }).click();
    await expect(page.getByText(`Added ${name} (${code})`)).toBeVisible();

    await page.getByLabel('Search countries').fill(name);
    await expect(page.getByText(`Showing 1 of`)).toBeVisible();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).last().click(); // the question's own button
    await expect(page.getByText(`Country ${name} removed`)).toBeVisible();
  });
});
