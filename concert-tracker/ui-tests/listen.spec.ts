/** Spotify's player on the pages (#178). Its frame is an empty page here (fixtures.ts). */
import { concertId, expect, noSeriousProblems, panel, prisma, sideways, test } from './fixtures';

const EMBED = 'https://open.spotify.com/embed/artist/';
const artist = (name: string) => prisma.artist.findUniqueOrThrow({ where: { name } });

for (const [where, open] of [['the panel', (id: number) => `/?concert=${id}`], ['the page', (id: number) => `/concerts/${id}`]] as const) {
  test(`${where} of a concert plays the performers who are on Spotify, one at a time`, async ({ page }) => {
    // Black Orchard and Iron Lullaby have an ID, Pale Harbour has none
    await page.goto(open(await concertId('Black Orchard', 'Praha')));
    const scope = where === 'the panel' ? panel(page) : page.locator('main, body').first();
    const listen = (name: string) => scope.getByRole('button', { name: new RegExp(`^${name} \\(.*listen\\)$`) });
    await expect(listen('Black Orchard')).toBeVisible();
    await expect(listen('Iron Lullaby')).toHaveAccessibleName('Iron Lullaby (you follow, listen)');
    await expect(scope.getByRole('listitem').filter({ hasText: 'Pale Harbour' }).first()).toBeVisible();
    await expect(listen('Pale Harbour')).toHaveCount(0);
    await expect(page.locator('iframe')).toHaveCount(0); // nothing from Spotify before it is asked for

    await listen('Black Orchard').click();
    await expect(page.locator('iframe')).toHaveAttribute('src', EMBED + (await artist('Black Orchard')).spotifyId);
    await expect(page.locator('iframe')).toHaveAttribute('title', 'Black Orchard on Spotify');
    await expect(page.locator('iframe')).toBeInViewport();
    await noSeriousProblems(page);
    expect(await sideways(page)).toBe(0);

    await listen('Iron Lullaby').click();
    await expect(page.locator('iframe')).toHaveCount(1);
    await expect(page.locator('iframe')).toHaveAttribute('title', 'Iron Lullaby on Spotify');
    await listen('Iron Lullaby').click();
    await expect(page.locator('iframe')).toHaveCount(0);
  });
}

test('an artist\'s page has the player, or a search for who has no ID', async ({ page }) => {
  const { id, spotifyId } = await artist('Ashen Meridian');
  await page.goto(`/artists/${id}`);
  await expect(page.locator('iframe')).toHaveAttribute('src', EMBED + spotifyId);
  await expect(page.getByRole('link', { name: 'Open in Spotify' })).toHaveAttribute('href', `https://open.spotify.com/artist/${spotifyId}`);
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);

  await page.goto(`/artists/${(await artist('Ruin & Reverie')).id}`);
  await expect(page.getByRole('link', { name: 'Search on Spotify' })).toHaveAttribute('href', 'https://open.spotify.com/search/Ruin%20%26%20Reverie/artists');
  await expect(page.locator('iframe')).toHaveCount(0);
});
