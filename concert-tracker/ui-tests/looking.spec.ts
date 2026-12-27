/** Concerts of somebody just followed are searched for at once (#350): the page says so, and has them when they are there, without a reload. The search itself is made up. */
import type { Page } from '@playwright/test';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const made: number[] = [];
test.afterEach(async () => void (await prisma.concert.deleteMany({ where: { id: { in: made.splice(0) } } }))); // other tests count them

/** An artist nobody else follows, and a question about them that is under way. */
async function asked(user: Account, band: string, follows = true) {
  const stamps = { createdAt: now(), updatedAt: now() };
  const name = `${user.username} ${band}`;
  const { id } = await prisma.artist.create({ data: { name, ...stamps } });
  if (follows) await prisma.userArtist.create({ data: { userId: user.id, artistId: id, ...stamps } });
  const { id: answer } = await prisma.searchAnswer.create({ data: { artistId: id, name, engine: 'claude', model: 'made-up-model', question: 4, check: 1, why: 'followed', beyond: '', crawled: false, leftOut: 0, atOnce: true, userId: user.id, askedAt: now(), price: 25_000 } });
  return { id, name, answer };
}
/** It comes back with so many concerts in Germany. */
async function answered({ id, name, answer }: Awaited<ReturnType<typeof asked>>, count: number) {
  const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { code: 'de' } });
  const { id: cityMappingId } = await prisma.cityMapping.findFirstOrThrow({ where: { countryId }, select: { id: true } });
  const [at, today] = [now(), now() - (now() % DAY)];
  for (let i = 0; i < count; i++) {
    const day = today + (30 + i) * DAY;
    made.push((await prisma.concert.create({ data: {
      eventName: `${name} Live ${i + 1}`, eventUrl: `https://example.org/${encodeURIComponent(name)}-${i}`, dateStart: day, dateEnd: day, venue: 'A Hall', cityMappingId, countryId, performers: JSON.stringify([name]),
      ticketLinks: '[]', createdAt: at, updatedAt: at, artists: { create: { artistId: id, isPrimary: true, createdAt: at } },
    } })).id);
  }
  await prisma.artistSearch.create({ data: { artistId: id, nextAt: at + 7 * DAY, askedAt: at, answeredAt: at } });
  await prisma.searchAnswer.update({ where: { id: answer }, data: { state: 'CHECKED' } });
}
const line = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

test('who follows somebody sees that their concerts are looked for, and what came of it', async ({ page, user }) => {
  const [vale, mire] = [await asked(user, 'Vale', false), await asked(user, 'Mire', false)];
  await page.goto('/artists');
  await expect(page.getByRole('heading', { level: 1, name: 'Artists' })).toBeVisible();
  await expect(page.getByText('Looking for')).toHaveCount(0);
  await page.getByLabel('Follow an artist').fill(user.username);
  const row = (name: string) => page.locator('#follow-search ~ div > div').filter({ has: page.getByText(name, { exact: true }) });
  for (const { name } of [vale, mire]) {
    await row(name).getByRole('button', { name: 'Follow', exact: true }).click();
    await expect(row(name)).toContainText('Looking for concerts…');
  }
  await expect(line(page, `Looking for concerts of ${mire.name} and ${vale.name}…`).or(line(page, `Looking for concerts of ${vale.name} and ${mire.name}…`))).toBeVisible();
  await page.getByRole('button', { name: /^All followed/ }).click();
  const card = (name: string) => page.getByRole('link').filter({ has: page.getByRole('heading', { name }) });
  await expect(card(mire.name)).toContainText('Looking for concerts…');
  await expect(card(mire.name)).not.toContainText('No upcoming concerts');
  await fine(page);

  await answered(vale, 2);
  await expect(row(vale.name)).toContainText('2 upcoming concerts');
  await expect(card(vale.name)).toContainText('2 upcoming concerts');
  await expect(line(page, `Looking for concerts of ${mire.name}…`)).toBeVisible();
  await answered(mire, 0);
  await expect(row(mire.name)).toContainText('No upcoming concerts in your countries');
  await expect(card(mire.name)).toContainText('No upcoming concerts in your countries');
  await expect(page.getByText('Looking for')).toHaveCount(0);
});

test('the list has them as soon as they are there', async ({ page, user }) => {
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  await prisma.userConcert.deleteMany({ where: { userId: user.id } });
  const rust = await asked(user, 'Rust');
  await page.goto('/');
  await expect(line(page, `Looking for concerts of ${rust.name}…`)).toBeVisible();
  await fine(page);
  await answered(rust, 1);
  await expect(page.getByText(`${rust.name} Live 1`).first()).toBeVisible();
  await expect(page.getByText('Looking for')).toHaveCount(0);
});

test('the list waits for a slow answer, and doesn’t ask twice meanwhile', async ({ page, user }, info) => {
  test.skip(info.project.name !== 'desktop', 'it takes some seconds, and is the same on a phone');
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  const flint = await asked(user, 'Flint');
  let [open, most] = [0, 0];
  await page.route('**/api/user-artists/looking', async (route) => {
    most = Math.max(most, ++open);
    const response = await route.fetch();
    await new Promise((r) => setTimeout(r, 5000)); // longer than until the next look
    open--;
    await route.fulfill({ response }).catch(() => {}); // nobody waits for it any more
  });
  await page.goto('/');
  await expect(line(page, `Looking for concerts of ${flint.name}…`)).toBeVisible();
  await answered(flint, 1);
  await expect(page.getByText(`${flint.name} Live 1`).first()).toBeVisible({ timeout: 25_000 });
  expect(most).toBe(1);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('the artists page doesn’t say that none have concerts while it looks', async ({ page, user }) => {
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  const moss = await asked(user, 'Moss');
  await page.goto('/artists');
  await expect(page.getByText('No upcoming concerts yet. Switch to All followed')).toBeVisible();
  await answered(moss, 0);
  await expect(page.getByText('None of your followed artists have upcoming concerts.')).toBeVisible();
  await expect(page.getByText('No upcoming concerts yet.')).toHaveCount(0);
});

test('a slow answer is waited for, and what is typed meanwhile goes first', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'it takes some seconds, and is the same on a phone');
  let count = 0;
  await page.route('**/api/artists/search?*', async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    if (q === 'other') return route.fulfill({ json: { artists: [{ id: 2, name: 'Other Band', imageUrl: null, following: false }] } });
    const isFirst = count++ === 0;
    if (!isFirst) await new Promise((r) => setTimeout(r, 5000)); // longer than until the next look
    await route.fulfill({ json: { artists: [{ id: 1, name: 'Slow Band', imageUrl: null, following: true, ...(isFirst ? { search: 'now', concerts: 0 } : { search: null, concerts: 2 }) }] } });
  });
  await page.goto('/artists');
  await page.getByLabel('Follow an artist').fill('slow');
  await expect(page.getByText('Looking for concerts…')).toBeVisible();
  await expect(page.getByText('2 upcoming concerts', { exact: true })).toBeVisible({ timeout: 25_000 });

  count = 0;
  await page.getByLabel('Follow an artist').fill('slow band');
  await expect(page.getByText('Looking for concerts…')).toBeVisible();
  await page.waitForRequest((r) => r.url().includes('q=slow')); // the next look is on its way
  const late = page.waitForResponse((r) => r.url().includes('q=slow'));
  await page.getByLabel('Follow an artist').fill('other');
  await expect(page.getByText('Other Band')).toBeVisible();
  await late;
  await expect(page.getByText('Other Band')).toBeVisible();
  await expect(page.getByText('Slow Band')).toHaveCount(0);
});

test('while a search of the user’s is under way there is no look in the background', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'it takes some seconds, and is the same on a phone');
  const asked: string[] = [];
  await page.route('**/api/artists/search?*', async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q')!;
    asked.push(q);
    if (q === 'mire') await new Promise((r) => setTimeout(r, 6000)); // a look is due meanwhile
    await route.fulfill({ json: { artists: [{ id: 1, name: `${q} band`, imageUrl: null, following: true, search: 'now', concerts: 0 }] } });
  });
  await page.goto('/artists');
  await page.getByLabel('Follow an artist').fill('vale');
  await expect(page.getByText('vale band')).toBeVisible();
  await page.getByLabel('Follow an artist').fill('mire');
  await expect(page.getByText('mire band')).toBeVisible({ timeout: 15_000 });
  expect(asked.filter((q) => q === 'mire')).toHaveLength(1);
});

test('a search that is never answered says so, and the next one works', async ({ page }) => {
  await page.addInitScript(() => { // twenty seconds are one here
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => timeout(ms / 20);
  });
  await page.route('**/api/artists/search?*', (route) => (route.request().url().endsWith('q=mute') ? undefined : route.fulfill({ json: { artists: [{ id: 1, name: 'Loud Band', imageUrl: null, following: false }] } })));
  await page.goto('/artists');
  await page.getByLabel('Follow an artist').fill('mute');
  await expect(page.getByText('Searching…')).toBeVisible();
  await expect(page.getByText("The search didn't work. Try again.")).toBeVisible();
  await expect(page.getByText('Searching…')).toHaveCount(0);
  await page.getByLabel('Follow an artist').fill('loud');
  await expect(page.getByText('Loud Band')).toBeVisible();
});

test('the page of an artist doesn’t say that there are none while it looks', async ({ page, user }) => {
  const sleet = await asked(user, 'Sleet');
  await asked(user, 'Tarn'); // somebody else's concerts are not what this page is about
  await page.goto(`/artists/${sleet.id}`);
  await expect(line(page, `Looking for concerts of ${sleet.name}…`)).toBeVisible();
  await expect(page.getByText('No concerts found for this artist.')).toHaveCount(0);
  await fine(page);
  await answered(sleet, 0);
  await expect(page.getByText('No concerts found for this artist.')).toBeVisible();
  await expect(page.getByText('Looking for')).toHaveCount(0);
});

test('a new user is told so at the artists of the setup, and in the settings', async ({ page, user }) => {
  await prisma.userSetting.create({ data: { userId: user.id, key: 'SETUP', value: 'artists', valueType: 'string', createdAt: user.createdAt, updatedAt: user.createdAt } });
  for (const band of ['Umber', 'Wane', 'Yarrow', 'Zeal']) await asked(user, band);
  await page.goto('/welcome');
  await expect(page.getByRole('heading', { level: 1, name: 'Whom do you want to see?' })).toBeVisible();
  await expect(line(page, 'Looking for concerts of 4 of your artists…')).toBeVisible();
  await fine(page);
  await page.goto('/settings?tab=countries');
  await expect(line(page, 'Looking for concerts of 4 of your artists…')).toBeVisible();
  await fine(page);
});

test('whoever comes later is said to come later', async ({ page, user }) => {
  await page.route('**/api/artists/search?*', (route) => route.fulfill({ json: { artists: [{ id: 1, name: 'Later Band', imageUrl: null, following: true, search: 'later', concerts: 0 }] } }));
  await page.goto('/artists');
  await page.getByLabel('Follow an artist').fill(user.username);
  await expect(page.getByText('Looked for over the next days')).toBeVisible();
});

test('without a session nobody hears whose concerts are looked for', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  expect((await context.request.get('/api/user-artists/looking')).status()).toBe(401);
  await context.close();
});
