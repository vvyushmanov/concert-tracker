import { expect, noSeriousProblems, prisma, test } from './fixtures';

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

test('the list narrows down while one types, and knows the names people use', async ({ page, user }) => {
  await page.goto('/settings?tab=countries');
  const field = page.getByRole('combobox', { name: 'Add New Country' });
  const options = page.getByRole('listbox', { name: 'Countries that fit' }).getByRole('option');
  await expect(options).toHaveCount(0);
  await field.fill('uni');
  await expect(options).toHaveText(['United Arab Emirates', 'United Kingdom', 'United States', 'United States Minor Outlying Islands']);
  await noSeriousProblems(page);

  // Not clear yet: nothing is guessed
  await field.press('Enter');
  await expect(page.getByText('Several countries fit. Pick one from the list.')).toBeVisible();
  await field.press('Escape');
  await expect(options).toHaveCount(0);

  await field.fill('engl');
  await expect(options).toHaveText(['United KingdomEngland']);
  await options.first().click();
  await expect(page.getByText(/^(Added|Country) United Kingdom \(gb\)/)).toBeVisible();
  await expect(field).toHaveValue('');
  expect(await prisma.userActiveCountry.count({ where: { userId: user.id, country: { code: 'gb' } } })).toBe(1);

  // With the keys, too
  await field.fill('kor');
  await expect(options).toHaveCount(2);
  await field.press('ArrowDown');
  await field.press('ArrowDown');
  await field.press('ArrowUp');
  await expect(page.getByRole('option', { name: 'South Korea', selected: true })).toBeVisible();
  await field.press('Enter');
  await expect(page.getByText(/^(Added|Country) South Korea \(kr\)/)).toBeVisible();
});

test.describe('a browser in another language', () => {
  test.use({ locale: 'de-DE' });
  test('finds a country by what it is called there', async ({ page }) => {
    await page.goto('/settings?tab=countries');
    await page.getByRole('combobox', { name: 'Add New Country' }).fill('öster');
    await expect(page.getByRole('option')).toHaveText(['AustriaÖsterreich']);
  });
});

test('the page of a country filters its concerts by artist and city', async ({ page }) => {
  await page.goto('/countries/Germany');
  const count = (n: number) => expect(page.getByText(new RegExp(`^${n} upcoming concerts?`))).toBeVisible();
  const card = (name: string) => page.locator('a[href^="/concerts/"]').filter({ hasText: name });
  await count(10);

  // Also where the artist isn't the headliner
  await page.getByLabel('Artist', { exact: true }).selectOption('Pale Harbour');
  await count(4);
  await expect(card('Songs for the Last Train')).toHaveCount(3);
  await page.getByLabel('City', { exact: true }).selectOption('berlin');
  await count(1);
  await expect(page.getByRole('heading', { name: 'berlin (1 concert)' })).toBeVisible();
  // The headliner isn't one of them
  await expect(card('Songs for the Last Train')).toContainText('Your artists:Pale HarbourIron Lullaby');

  await page.getByRole('button', { name: 'Clear All' }).click();
  await count(10);
  await page.getByLabel('Sort By').selectOption('playcount');
  await expect(page.locator('a[href^="/concerts/"]').first()).toContainText('Hollow Sun Tour');
});

test('Back after a change of the countries shows the list with the new ones', async ({ page, user, isMobile }) => {
  const german = page.getByRole('article').filter({ hasText: 'Berlin' });
  await page.goto('/');
  await expect(german.first()).toBeVisible();
  await page.getByRole('button', { name: isMobile ? 'More' : /^Account: / }).click();
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Countries', exact: true }).click();
  await page.getByPlaceholder('Search by name or code...').fill('germany');
  await page.getByRole('button', { name: 'Deactivate' }).click();
  await expect(page.getByText('Country deactivated')).toBeVisible();
  expect(await prisma.userActiveCountry.count({ where: { userId: user.id, country: { code: 'de' } } })).toBe(0);
  await page.goBack();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('article').first()).toBeVisible();
  await expect(german).toHaveCount(0);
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
