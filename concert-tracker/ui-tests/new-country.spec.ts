/** A country nobody had before (#361): it says that its concerts are on their way, until it has been crawled. */
import type { Locator, TestInfo } from '@playwright/test';
import { expect, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';

// Tests run at the same time, and a crawl counts for everybody: each worker has a country of its own
const NAMES = ['Iceland', 'Cyprus', 'Andorra', 'Monaco', 'San Marino', 'Bhutan', 'Tonga', 'Fiji', 'Samoa', 'Palau', 'Nauru', 'Belize', 'Lesotho', 'Malawi', 'Togo', 'Chad'];
const CODES = ['is', 'cy', 'ad', 'mc', 'sm', 'bt', 'to', 'fj', 'ws', 'pw', 'nr', 'bz', 'ls', 'mw', 'tg', 'td'];
const mine = ({ parallelIndex: i }: TestInfo) => ({ name: NAMES[i % NAMES.length], code: CODES[i % CODES.length] });
const text = (name: string) => `We haven't looked for concerts in ${name} yet. They come with the next search, usually within half a day.`;
const now = () => Math.floor(Date.now() / 1000);

/** The crawler's first page of it is stored. */
const crawled = (code: string) => {
  const at = now() - 7 * 3600; // not the last page: deliveries.spec.ts has that
  return prisma.ingestBatch.create({ data: { batchId: `new-country-spec-${process.pid}-${now()}-${code}-p1`, status: 'DONE', payload: '[]', listings: 1, createdAt: at, finishedAt: at } });
};
const forget = (code: string) => prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: 'new-country-spec-', contains: `-${code}-p` } } });
test.beforeEach(async ({}, info) => void (await forget(mine(info).code)));
test.afterEach(async ({}, info) => void (await forget(mine(info).code)));

async function onlyThis(user: Account, { name, code }: { name: string; code: string }) {
  const stamps = { createdAt: now(), updatedAt: now() };
  const country = await prisma.country.upsert({ where: { code }, update: {}, create: { name, code, ...stamps } });
  await prisma.userActiveCountry.deleteMany({ where: { userId: user.id } });
  await prisma.userActiveCountry.create({ data: { userId: user.id, countryId: country.id, createdAt: now() } });
}

test('the setup says so, where the country is chosen and at the artists', async ({ page, user }, info) => {
  const { name, code } = mine(info);
  await prisma.userSetting.create({ data: { userId: user.id, key: 'SETUP', value: 'countries', valueType: 'string', createdAt: user.createdAt, updatedAt: user.createdAt } });
  await page.goto('/welcome');
  await expect(page.getByRole('button', { name: 'Germany', pressed: true })).toBeVisible();
  await expect(page.getByText("We haven't looked")).toHaveCount(0); // those of the seed have concerts
  // The whole list is seen as one types, above the bar with Next
  const field = page.getByLabel('Another country');
  await field.pressSequentially('uni');
  const last = page.getByRole('option').last();
  await expect(last).toHaveText('United States Minor Outlying Islands');
  const bottom = async (what: Locator) => { const box = (await what.boundingBox())!; return box.y + box.height; };
  const bar = page.getByRole('button', { name: 'Next' });
  await expect.poll(async () => (await bottom(last)) < (await bar.boundingBox())!.y).toBe(true);
  await field.fill(name);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText(text(name))).toBeVisible();
  await noSeriousProblems(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Whom do you want to see?' })).toBeVisible();
  await expect(page.getByText(text(name))).toBeVisible();

  await crawled(code);
  await page.reload();
  await expect(page.getByRole('region', { name: 'On stage in your countries' })).toBeVisible();
  await expect(page.getByText("We haven't looked")).toHaveCount(0);
});

test('the settings say so beside the country, as long as it is on the list', async ({ page }, info) => {
  const { name, code } = mine(info);
  await page.goto('/settings?tab=countries');
  await page.getByPlaceholder('Country name or ISO code (e.g., Germany or DE)').fill(name);
  await page.getByRole('button', { name: 'Add Country' }).click();
  const note = page.getByText(text(name));
  await expect(note).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await page.getByPlaceholder('Search by name or code...').fill(name);
  await page.getByRole('button', { name: 'Deactivate' }).click();
  await expect(note).toHaveCount(0);
  await page.getByRole('button', { name: 'Activate' }).click();
  await expect(note).toBeVisible();
  await noSeriousProblems(page);

  await crawled(code);
  await page.reload();
  await page.getByPlaceholder('Search by name or code...').fill(name);
  await expect(page.getByRole('button', { name: 'Deactivate' })).toBeVisible();
  await expect(note).toHaveCount(0);
});

test('an empty list and an empty calendar say so, instead of asking for what is there', async ({ page, user }, info) => {
  const country = mine(info);
  await onlyThis(user, country);
  for (const path of ['/', '/calendar']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Your concerts are on their way' })).toBeVisible();
    await expect(page.getByText(text(country.name))).toBeVisible();
    await expect(page.getByText('pick your countries')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Choose more artists' })).toBeVisible();
    await noSeriousProblems(page);
  }

  // Who follows nobody has to do that, too
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No matching concerts yet' })).toBeVisible();
  await expect(page.getByText('Follow some artists to see relevant concerts.')).toBeVisible();
  await expect(page.getByText(text(country.name))).toBeVisible();

  await crawled(country.code);
  await page.reload();
  await expect(page.getByText('Follow some artists and pick your countries to see relevant concerts.')).toBeVisible();
  await expect(page.getByText("We haven't looked")).toHaveCount(0);
});

test('what was stays on the list, although nothing is ahead', async ({ page, user }, info) => {
  const country = mine(info);
  await onlyThis(user, country);
  const at = now();
  const day = at - (at % 86400) - 20 * 86400;
  const name = `${user.username} Band`;
  const [{ id: countryId }, { id: cityMappingId }, { id: artistId }] = await Promise.all([
    prisma.country.findUniqueOrThrow({ where: { code: country.code } }),
    prisma.cityMapping.findFirstOrThrow({ select: { id: true } }),
    prisma.artist.create({ data: { name, createdAt: at, updatedAt: at } }), // nobody else's: the other tests here want an empty list
  ]);
  await prisma.userArtist.create({ data: { userId: user.id, artistId, createdAt: at, updatedAt: at } });
  const { id } = await prisma.concert.create({ data: {
    eventName: `${name} Farewell`, eventUrl: `https://example.org/${user.username}-farewell`, dateStart: day, dateEnd: day, venue: 'A Hall', cityMappingId, countryId, performers: JSON.stringify([name]),
    ticketLinks: '[]', createdAt: at, updatedAt: at, artists: { create: { artistId, isPrimary: true, createdAt: at } },
  } });
  try {
    await page.goto('/?past=1');
    await expect(page.getByText(text(country.name))).toBeVisible();
    await expect(page.getByText(`${name} Farewell`).first()).toBeVisible();
    await noSeriousProblems(page);
  } finally {
    await prisma.concert.delete({ where: { id } }); // the calendar's tests count on the oldest one
  }
});
