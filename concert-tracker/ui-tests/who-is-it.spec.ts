/** Somebody new, by a typed name (#350): MusicBrainz says who that is before anything is stored. It is played by tests/fake-spotify.ts. */
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';

type Known = { id: string; name: string; score?: number; disambiguation?: string; aliases?: { name: string }[] };
/** Whom MusicBrainz finds by what is typed. null: it is still thinking. */
const knows = (page: Page, typed: string, artists: Known[] | null) => page.request.post(`${process.env.SPOTIFY_API_URL}/musicbrainz`, { data: { name: typed, artists } });
const known = (name: string, more: Partial<Known> = {}): Known => ({ id: randomUUID(), name, ...more });
const box = (page: Page) => page.getByLabel('Follow an artist');
const results = (page: Page) => page.locator('#follow-search ~ div');
const add = (page: Page) => results(page).getByRole('button', { name: 'Add & follow' });
const choice = (page: Page) => results(page).getByRole('group', { name: 'Which one do you mean?' });
const follows = (user: Account, name: string) => prisma.userArtist.findFirst({ where: { userId: user.id, artist: { name } }, select: { artist: { select: { mbid: true, name: true } } } });
/** Its row in the results is the one of an artist who is followed. */
const isFollowed = (page: Page, name: string) => expect(results(page).locator('> div').filter({ has: page.getByText(name, { exact: true }) }).getByRole('button', { name: 'Following' })).toBeVisible();

test('the only one of that name is followed at once', async ({ page, user }) => {
  const name = `${user.username} Vale`;
  const vale = known(name);
  await knows(page, name.toLowerCase(), [vale, known(`${name} Tribute`, { score: 60 })]);
  await page.goto('/artists');
  await box(page).fill(name.toLowerCase());
  await add(page).click();
  await isFollowed(page, name);
  await expect(box(page)).toHaveValue(name);
  expect(await follows(user, name)).toEqual({ artist: { mbid: vale.id, name } });
});

test('nobody is a new artist before it is known whom we have', async ({ page }) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/artists/search?*', async (route) => { await held; await route.continue(); });
  await page.goto('/artists');
  const asked = page.waitForRequest('**/api/artists/search?*');
  await box(page).fill('Glass Cathedra');
  await expect(results(page)).toHaveText('Searching…'); // also while nobody has been asked yet
  await asked;
  await expect(results(page)).toHaveText('Searching…');
  answer();
  await expect(add(page)).toBeVisible();
  await expect(results(page)).toContainText('Glass Cathedral');
});

test('an answer to what was typed before says nothing about what is typed now', async ({ page }) => {
  // The page only asks once the typing has paused: here time stands still, but for runFor
  await page.clock.install();
  await page.addInitScript(() => {
    const json = Response.prototype.json;
    Response.prototype.json = async function () {
      const body = await json.call(this);
      if (this.url.endsWith('q=First')) setTimeout(() => document.body.setAttribute('data-first', 'read')); // after whatever the page does with it
      return body;
    };
  });
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/artists/search?q=First', async (route) => { await held; await route.fulfill({ json: { artists: [] } }); });
  await page.goto('/artists');
  await expect(box(page)).toBeEditable();
  await page.clock.pauseAt(Date.now() + 60_000);
  const asked = page.waitForRequest('**/api/artists/search?q=First');
  await box(page).fill('First');
  await page.clock.runFor(400);
  await asked;
  await box(page).fill('Glass Cathedra');
  answer();
  await expect(async () => { await page.clock.runFor(1); await expect(page.locator('body')).toHaveAttribute('data-first', 'read', { timeout: 50 }); }).toPass({ intervals: [20], timeout: 5000 });
  await expect(results(page)).toHaveText('Searching…');
  await page.clock.runFor(400);
  await expect(results(page)).toContainText('Glass Cathedral');
  await expect(add(page)).toBeVisible();
});

test('of several the user chooses, and a name is one artist’s', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 409/);
  const name = `${user.username} Gojira`;
  const [french, vapor] = [known(name, { disambiguation: 'French metal' }), known(name, { score: 79, disambiguation: 'vaporwave' })];
  await knows(page, name, [french, vapor]);
  await page.goto('/artists');
  await box(page).fill(name);
  await add(page).click();
  await expect(choice(page)).toContainText('French metal');
  expect(await follows(user, name)).toBeNull();
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
  await choice(page).getByRole('button', { name: `Follow ${name}, vaporwave` }).click();
  await isFollowed(page, name);
  expect(await follows(user, name)).toEqual({ artist: { mbid: vapor.id, name } });

  const typo = `${user.username} Gorija`;
  await knows(page, typo, [{ ...french, aliases: [{ name: typo }] }]);
  await box(page).fill(typo);
  await add(page).click();
  await choice(page).getByRole('button', { name: `Follow ${name}, French metal` }).click();
  await expect(page.getByRole('alert').filter({ hasText: `${typo}: another artist with this name is here already.` })).toBeVisible();
});

test('a typo is no artist: whoever is meant is followed under their own name', async ({ page, user }) => {
  const [typo, name] = [`${user.username} Metalica`, `${user.username} Metallica`];
  const real = known(name, { aliases: [{ name: typo }] });
  await knows(page, typo, [real]);
  await page.goto('/artists');
  await box(page).fill(typo);
  await add(page).click();
  await expect(choice(page)).toContainText('Is it this one?');
  await choice(page).getByRole('button', { name: `Follow ${name}` }).click();
  await isFollowed(page, name);
  await expect(box(page)).toHaveValue(name);
  expect(await follows(user, name)).toEqual({ artist: { mbid: real.id, name } });
  expect(await prisma.artist.count({ where: { name: typo } })).toBe(0);

  // The same typo once more: they are followed already
  await box(page).fill(typo);
  await add(page).click();
  await expect(choice(page).getByText('Following')).toBeVisible();
  await expect(choice(page).getByRole('button', { name: `Follow ${name}` })).toHaveCount(0);
  await choice(page).getByRole('button', { name: `Add “${typo}”` }).click();
  await isFollowed(page, typo);
  expect(await prisma.artist.findUniqueOrThrow({ where: { name: typo } })).toMatchObject({ mbid: null, mbidSource: 'none' }); // no job takes them for the real one again
});

test('whom nobody knows can be added all the same', async ({ page, user }) => {
  const name = `${user.username} Garage`;
  await page.goto('/artists');
  await box(page).fill(name);
  await add(page).click();
  await expect(results(page)).toContainText(`Nobody is known by the name “${name}”. Is it spelled right?`);
  await noSeriousProblems(page);
  await results(page).getByRole('button', { name: 'Add it anyway' }).click();
  await isFollowed(page, name);
});

test('without an answer the user decides, and nobody waits for one that isn’t wanted any more', async ({ page, user }) => {
  const name = `${user.username} Mire`;
  await knows(page, name, [known(name)]);
  let isBusy = true;
  await page.route('**/api/artists/lookup?*', (route) => (isBusy ? route.fulfill({ json: { isBusy, isSure: false, choices: [] } }) : route.continue()));
  await page.goto('/artists');
  await box(page).fill(name);
  await add(page).click();
  await expect(results(page)).toContainText(`“${name}” couldn’t be looked up just now.`);
  await expect(results(page).getByRole('button', { name: 'Add it anyway' })).toBeEnabled();
  isBusy = false;
  await results(page).getByRole('button', { name: 'Try again' }).click();
  await isFollowed(page, name);

  const slow = `${user.username} Slow`;
  await knows(page, slow, null);
  await box(page).fill(slow);
  await add(page).click();
  await expect(results(page)).toContainText(`Looking “${slow}” up…`);
  await box(page).fill(`${user.username} Other`);
  await expect(results(page)).toContainText(`Add new artist “${user.username} Other”`);
  const answer = page.waitForResponse('**/api/artists/lookup?*');
  await knows(page, slow, [known(slow)]);
  await answer;
  await expect(add(page)).toBeEnabled();
  expect(await follows(user, slow)).toBeNull();
});

test('an artist who isn’t one of MusicBrainz’s is not followed by the name', async ({ page, user }) => {
  const name = `${user.username} Metalica`;
  const answer = await page.request.post('/api/user-artists', { data: { mbid: 'nonsense', name } });
  expect([answer.status(), await prisma.artist.count({ where: { name } })]).toEqual([400, 0]);
});

test('without a session nobody is looked up', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  expect((await context.request.get('/api/artists/lookup?name=Vale')).status()).toBe(401);
  await context.close();
});
