/** An admin looks for another image of an artist (#206). What the sources say is made up here: tests/metadata-images.test.ts has the lookup. */
import type { NewImage } from '../lib/metadataJobs';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';

const artist = (name: string) => prisma.artist.findUniqueOrThrow({ where: { name } });

test.describe('an admin', () => {
  test.use({ role: 'ADMIN' });

  test("asks for another image on the artist's page, and is told what came of it", async ({ page, allowErrors }) => {
    allowErrors(/Failed to load resource/);
    const { id, imageUrl } = await artist('Black Orchard');
    let answer: NewImage | null = { outcome: 'same', problem: null };
    let letGo = () => {};
    const waits = new Promise<void>((resolve) => { letGo = resolve; });
    await page.route(`**/api/admin/artists/${id}/image`, async (route) => {
      await waits;
      return answer ? route.fulfill({ json: answer }) : route.fulfill({ status: 500, json: {} });
    });
    await page.goto(`/artists/${id}`);
    const button = page.getByRole('button', { name: imageUrl ? 'Look for another image' : 'Look for an image' });
    await button.click();
    await expect(page.getByRole('button', { name: 'Looking for an image…' })).toBeDisabled();
    letGo();
    const said = page.getByRole('status').filter({ hasText: /\S/ });
    await expect(said).toHaveText('There is no other image.');
    await expect(button).toBeEnabled();
    await noSeriousProblems(page);
    expect(await sideways(page)).toBe(0);

    answer = { outcome: 'unanswered', problem: 'Spotify: 1 lookup(s) skipped (paused until 2027-01-15 12:30:00 UTC: 1 failure(s) in a row, last: its quota is used up)' };
    await button.click();
    await expect(said).toHaveText(`Not everybody has answered. The next metadata refresh asks again. ${answer.problem}`);
    expect(await sideways(page)).toBe(0);
    answer = null;
    await button.click();
    await expect(said).toHaveText("That didn't work. Try again.");
  });

  test('gets no image of an artist nobody knows', async ({ page }) => {
    for (const id of ['999999999', 'x', '1e3']) expect((await page.request.post(`/api/admin/artists/${id}/image`)).status(), id).toBe(404);
  });
});

test('others have no such button', async ({ page }) => {
  const { id } = await artist('Black Orchard');
  await page.goto(`/artists/${id}`);
  await expect(page.getByRole('link', { name: 'View on Last.fm' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Look for/ })).toHaveCount(0);
  expect((await page.request.post(`/api/admin/artists/${id}/image`)).status()).toBe(403);
});
