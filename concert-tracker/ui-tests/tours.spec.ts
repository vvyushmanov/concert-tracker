import { expect, opener, panel, test, tour } from './fixtures';

test('a tour lists its dates, and a date opens the concert', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Tours' }).click();
  await expect(page).toHaveURL('/?view=tours');
  const card = tour(page, 'Ashen Meridian');
  const toggle = card.getByRole('button', { name: /dates of Ashen Meridian/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(card.getByRole('listitem')).toHaveCount(11);
  await opener(card.getByRole('listitem').filter({ hasText: 'Praha' })).click();
  await expect(panel(page).getByRole('definition').getByText('Praha, Czech Republic')).toBeVisible();
  await page.goBack();
  // Still open: Back closes the panel only.
  await expect(card.getByRole('listitem')).toHaveCount(11);
});

test('the head of a tour names the best flight', async ({ page }) => {
  await page.goto('/?view=tours');
  // Berlin (€141, 7.6 h both ways) beats Wien on sale for €146, and Warszawa for €1,240.
  await expect(tour(page, 'Ashen Meridian')).toContainText(/Best flight Berlin DE/);
  await expect(tour(page, 'Ashen Meridian')).toContainText('~€141');
  // No flight is known for this one: the closest date by distance.
  await expect(tour(page, 'Pale Harbour · Iron')).toContainText(/Closest Köln DE/);
});

test('with a country filter a tour keeps all its dates, the others in grey', async ({ page }) => {
  await page.goto('/?view=tours&cc=de');
  const card = tour(page, 'Ashen Meridian');
  await expect(card).toContainText('4 of 11 dates match');
  await card.getByRole('button', { name: /dates of Ashen Meridian/ }).click();
  await expect(card.getByRole('listitem')).toHaveCount(11);
  await expect(card.getByRole('listitem').filter({ hasText: '(outside your filters)' })).toHaveCount(7);
  await expect(tour(page, 'Glass Cathedral')).toHaveCount(0);
});

test('a date the source dropped is counted in the head', async ({ page }) => {
  await page.goto('/?view=tours');
  await expect(tour(page, 'Saint Voltage')).toContainText('1 no longer listed');
});
