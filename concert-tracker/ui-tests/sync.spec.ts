import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, noSeriousProblems, test } from './fixtures';

test('a second Last.fm sync while one runs says so, and the first one ends as usual', async ({ page, context, user }) => {
  // How ui-tests/scripts/sync_user_artists.py and this test talk
  const files = path.join(__dirname, 'out/sync');
  const [running, go] = [path.join(files, `${user.id}.running`), path.join(files, `${user.id}.go`)];
  mkdirSync(files, { recursive: true });
  for (const f of [running, go]) rmSync(f, { force: true }); // of a run with another database

  await page.goto('/artists');
  await page.getByRole('button', { name: 'Sync from Last.fm' }).click();
  await expect(page.getByRole('button', { name: 'Syncing…' })).toBeDisabled();
  await expect.poll(() => existsSync(running)).toBe(true);

  // The same user in another tab, where nothing shows that it runs
  const tab = await context.newPage();
  await tab.goto('/artists');
  const sync = tab.getByRole('button', { name: 'Sync from Last.fm' });
  await sync.click();
  await expect(tab.getByText('Your artists are being synced already. Reload the page in a minute or two to see them.')).toBeVisible();
  await expect(sync).toBeEnabled();
  await noSeriousProblems(tab);

  writeFileSync(go, '');
  const done = 'Synced 3 artists (0 new, 3 updated).';
  await expect(page.getByText(done)).toBeVisible();
  await sync.click();
  await expect(tab.getByText(done)).toBeVisible();
});
