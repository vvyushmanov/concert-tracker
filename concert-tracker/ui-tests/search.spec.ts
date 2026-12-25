/** The admin's page of the concert search (#348): what it found, and a concert that is judged. Turning it on and starting it: admin.spec.ts. The search itself: tests/concert-search.test.ts. */
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
import { madeUpSearch } from './made-up-search';

test.use({ role: 'ADMIN' });

test('an admin reads what the search found, and says that a concert is wrong', async ({ page, user }) => {
  const artist = `Band of ${user.username}`;
  const { claimId, day } = await madeUpSearch(artist);
  const judged = async () => { const c = await prisma.searchClaim.findUniqueOrThrow({ where: { id: claimId } }); return [c.judged, c.judgedWhy]; };
  await page.goto('/admin/search');
  const row = (name: string) => page.getByRole('region', { name: 'What it found' }).getByRole('row', { name: new RegExp(`^${name}`) });
  await expect(row('Seen on a page')).toBeVisible();
  await expect(row('Cost of a new one')).toContainText('$');
  await expect(row('Asked at once')).toContainText('%');
  await expect(page.getByRole('region', { name: 'Where concerts were lost' }).getByRole('row', { name: /^Not on its pages: day/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Versions of the question' })).toContainText('made-up-model');
  await expect(page.getByRole('region', { name: "Sites that can't be read" }).getByRole('row', { name: /^club\.example/ })).toContainText('HTTP 403');

  const answer = page.locator('details').filter({ hasText: artist }).first();
  await expect(answer.locator('summary')).toContainText('just followed, asked at once, $0.03');
  await answer.locator('summary').click();
  await expect(answer.getByText('Held back: postponed')).toBeVisible();
  await expect(answer.getByText('Seen on a page, new to the app')).toBeVisible();
  await noSeriousProblems(page);

  const it = page.getByRole('group', { name: `${artist}, ${day}` });
  await it.getByRole('button', { name: 'Wrong' }).click();
  await it.getByLabel('What is wrong?').fill('A cover band');
  await it.getByRole('button', { name: 'Take it off' }).click();
  await expect(it.getByRole('status')).toContainText('Marked as wrong (A cover band): this answer no longer counts.');
  expect(await judged()).toEqual(['wrong', 'A cover band']);
  expect(await sideways(page)).toBe(0);
  await page.reload();
  await expect(it).toBeHidden();
  await page.getByText(/^Looked at in the last two weeks/).click();
  await expect(it.getByRole('status')).toContainText('(A cover band)');
  await noSeriousProblems(page);
  await it.getByRole('button', { name: 'Undo' }).click();
  await expect(it.getByRole('button', { name: 'Wrong' })).toBeVisible();
  expect(await judged()).toEqual([null, null]);
  await it.getByRole('button', { name: 'Wrong' }).click();
  await expect(it.getByLabel('What is wrong?')).toHaveValue('');
  await page.reload();
  await it.getByRole('button', { name: 'Wrong' }).click();
  await it.getByLabel('What is wrong?').fill('Never mind');
  await it.getByRole('button', { name: 'Cancel' }).click();
  await it.getByRole('button', { name: 'Right' }).click();
  await expect(it.getByRole('status')).toContainText('Marked as right.');
  expect(await judged()).toEqual(['right', null]);
  await it.getByRole('button', { name: 'Undo' }).click();
  await expect(it.getByRole('button', { name: 'Right' })).toBeVisible();
  expect(await judged()).toEqual([null, null]);
});

test('only an admin may, and what is asked for has to make sense', async ({ page, browser, baseURL }) => {
  const status = async (url: string, data: object) => (await page.request.post(url, { data })).status();
  for (const most of [0, 101, 1.5, '5']) expect(await status('/api/admin/search', { most }), `${most} artists`).toBe(400);
  expect(await status('/api/admin/search/claims/2000000000', { judged: 'wrong' })).toBe(404);
  expect(await status('/api/admin/search/claims/1', { judged: 'maybe' })).toBe(400);
  // The numbers for whoever improves the search: a bearer, no session
  expect((await page.request.get('/api/ingest/search')).status()).toBe(401);
  const stranger = await browser.newContext({ baseURL });
  const answer = await stranger.request.get('/api/ingest/search?days=7&examples=1', { headers: { Authorization: 'Bearer ui-tests-metrics' } });
  expect(answer.status()).toBe(200);
  expect(Object.keys(await answer.json())).toEqual(['now', 'days', 'state', 'numbers', 'before', 'versions', 'crawled', 'sites', 'leftOut', 'examples']);
  expect((await stranger.request.get('/api/ingest/search?days=all', { headers: { Authorization: 'Bearer ui-tests-metrics' } })).status()).toBe(400);
  expect(await (await stranger.request.get('/api/ingest/metrics', { headers: { Authorization: 'Bearer ui-tests-metrics' } })).text()).toMatch(/^concert_search_concerts_7d\{verdict="confirmed"\} \d+$/m);
  await stranger.close();
});

test.describe('somebody else', () => {
  test.use({ role: 'USER' });
  test('sees neither the page nor its numbers', async ({ page, allowErrors }) => {
    allowErrors(/403/);
    expect((await page.request.post('/api/admin/search', { data: { most: 1 } })).status()).toBe(403);
    expect((await page.request.post('/api/admin/search/claims/1', { data: { judged: 'wrong' } })).status()).toBe(403);
    await page.goto('/admin/search');
    await expect(page).toHaveURL('/');
  });
});
