/** A concert without a poster (#352): the photo of its artist, or a letter. `ux/seed.ts` has both. */
import { concertId, expect, noSeriousProblems, opener, panel, prisma, row, test, tour } from './fixtures';

const picture = '[data-picture]';

test('a photo of the artist stands in for the poster, and is not called one', async ({ page }) => {
  // The row names Northlane Ghosts first, of whom there is no photo
  await page.goto('/?view=tours');
  await expect(tour(page, 'Northlane Ghosts · Ember').locator(picture).first()).toHaveAttribute('data-picture', 'photo');
  await expect(tour(page, 'Ashen Meridian').locator(picture).first()).toHaveAttribute('data-picture', 'poster');

  await page.goto('/?q=Ember');
  const night = row(page, 'Northlane Ghosts', 'Athens');
  await expect(night.locator(picture)).toHaveAttribute('data-picture', 'photo');
  await opener(night).click();
  await expect(panel(page).getByText('Artist: Ember Protocol')).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Enlarge the poster' })).toHaveCount(0);
  await expect(panel(page).getByRole('img', { name: /poster/i })).toHaveCount(0);
  await noSeriousProblems(page);

  await page.goto(`/concerts/${await concertId('Ember Protocol', 'Athens')}`);
  await expect(page.getByText('Artist: Ember Protocol')).toBeVisible();
  await noSeriousProblems(page);
});

test('without a photo there is the first letter of the artist the row names', async ({ page }) => {
  await page.goto('/');
  const night = row(page, 'Iron Lullaby', 'Sofia');
  await expect(night.locator(picture)).toHaveText('I');
  await noSeriousProblems(page);
  await opener(night).click();
  await expect(panel(page).getByRole('heading', { name: /Iron Lullaby/ })).toBeVisible();
  await expect(panel(page).getByText(/^Artist: /)).toHaveCount(0);

  // A card, too: they are all as high as one with a picture
  await page.goto('/countries/Bulgaria');
  await expect(page.locator(picture).filter({ hasText: 'I' })).toBeVisible();
  await noSeriousProblems(page);
});

test("the cards on an artist's page have it, too", async ({ page }) => {
  const { id } = await prisma.artist.findFirstOrThrow({ where: { name: 'Ember Protocol' } });
  await page.goto(`/artists/${id}`);
  const card = page.getByRole('link').filter({ has: page.getByRole('heading', { name: /Signal Lost/ }) }).first();
  await expect(card.locator(picture)).toHaveAttribute('data-picture', 'photo');
  await noSeriousProblems(page);
});
