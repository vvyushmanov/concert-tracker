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
