/** Settings → Backup (#326): the file, what it would change, and the import. What an import does in every case: tests/backup.test.ts. */
import { readFileSync } from 'fs';
import type { Page } from '@playwright/test';
import type { Backup } from '@/lib/backup/format';
import { concertId, expect, lightInTheDark, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';

const DAY = 86_400;
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await lightInTheDark(page)).toEqual([]);
  expect(await sideways(page)).toBe(0);
};
const open = async (page: Page) => {
  await page.goto('/settings?tab=backup');
  await expect(page.getByRole('heading', { name: 'Download your backup' })).toBeVisible();
};
const download = async (page: Page): Promise<{ name: string; text: string; file: Backup }> => {
  const arrives = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download' }).click();
  const file = await arrives;
  const text = readFileSync(await file.path(), 'utf8');
  return { name: file.suggestedFilename(), text, file: JSON.parse(text) };
};
const choose = async (page: Page, content: object | string) => {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^Choose (a|another) file$/ }).click();
  await (await chooser).setFiles({ name: 'my-backup.json', mimeType: 'application/json', buffer: Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)) });
};
/** The line of the preview with this name. */
const line = (page: Page, what: string) => page.locator('dl > div').filter({ hasText: what }).locator('dd');
const markOf = (user: Account, concert: number) => prisma.userConcert.findUnique({ where: { userId_concertId: { userId: user.id, concertId: concert } } });

const said = (page: Page, text: string) => expect(page.getByRole('status').filter({ hasText: text })).toBeVisible();

/** Other tests look at all concerts there are. */
const made: string[] = [];
test.afterEach(async () => {
  await prisma.userConcert.deleteMany({ where: { concert: { eventUrl: { in: made } } } }); // a mark holds its concert
  await prisma.concert.deleteMany({ where: { eventUrl: { in: made } } });
});
/** One that this server doesn't know, of an artist nobody follows: it is on nobody's list. On a day of its own, or it is the show that a test beside this one stores. */
const unknown = (file: Backup): Backup['concerts'][number] => {
  const day = new Date((file.madeAt + (200 + 2 * test.info().parallelIndex) * DAY) * 1000).toISOString().slice(0, 10);
  const number = 700_000_000 + (process.pid % 100_000) * 100 + made.length;
  const event_url = `https://en.concerts-metal.com/concert_-_Copper_Teeth-${number}.html`;
  made.push(event_url);
  const seenAt = file.madeAt - DAY;
  return {
    name: `${day} ${event_url}`,
    listing: {
      event_url, event_name: `Copper Teeth, the night no. ${number}`, date_start: day, date_end: day, venue: 'Salão Nove',
      city: 'Berlin', country: 'de', postal_code: null, performers: ['Copper Teeth'], image_url: null, organizer: null, organizer_url: null, ticket_links: [],
    },
    seenAt, goneAt: null, sources: [{ url: event_url, said: null, since: null, seenAt, goneAt: null, artist: null, pages: [] }],
  };
};

test('a backup is downloaded, shown and imported', async ({ page, user }) => {
  const wien = await concertId('Ashen Meridian', 'Wien');
  const lyon = await concertId('Saint Voltage', 'Lyon');
  const old = { userId: user.id, createdAt: 1000, updatedAt: 1000 };
  await prisma.userConcert.deleteMany({ where: { userId: user.id, concertId: { in: [wien, lyon] } } });
  await prisma.userConcert.createMany({ data: [{ ...old, concertId: wien, status: 'GOING', notes: 'Hotel at the station', isPrivate: true }, { ...old, concertId: lyon, status: 'INTERESTED', notes: 'Ask Ana' }] });

  await open(page);
  await expect(page.getByText('Not in it: how you sign in, your connections to Spotify')).toBeVisible();
  await expect(page.getByText('only an admin’s import adds them')).toBeVisible();
  await fine(page);
  const { name, text, file } = await download(page);
  expect(name).toMatch(/^concert-tracker-\d{4}-\d\d-\d\d\.json$/);
  expect([file.app, file.version]).toEqual(['concert-tracker', 2]);
  expect(text).toContain('Hotel at the station');
  expect(text).not.toContain(user.hashedPassword);

  await choose(page, text);
  await expect(page.getByText('All that can be imported from this file is here already.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import' })).toHaveCount(0);

  // The same user somewhere else: another note, one mark gone, an artist gone, and a concert this server doesn't know
  const lost = await prisma.userArtist.findFirstOrThrow({ where: { userId: user.id }, include: { artist: true } });
  await prisma.userArtist.delete({ where: { id: lost.id } });
  await prisma.userConcert.deleteMany({ where: { userId: user.id, concertId: wien } });
  const theirs = file.marks.find((m) => m.notes === 'Ask Ana')!;
  Object.assign(theirs, { status: 'GOING', notes: 'Ana has the tickets', updatedAt: file.madeAt - 60 });
  const extra = unknown(file);
  file.concerts.push(extra);
  file.marks.push({ concert: extra.name, status: 'GOING', notes: null, private: false, createdAt: 2000, updatedAt: 2000 });
  await choose(page, file);
  await said(page, 'What my-backup.json would do:');
  await expect(line(page, 'Marks and notes')).toHaveText('1 added, 1 changed');
  await expect(line(page, 'Artists you follow')).toHaveText('1 added');
  await expect(page.getByText('1 note of yours gives way to a newer one from the file.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Left out' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Concerts left out' }).getByRole('listitem')).toHaveText([new RegExp(`^${extra.listing.event_name} · Berlin · `)]);
  await fine(page);
  expect(await markOf(user, wien), 'the preview stores nothing').toBeNull();

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Left out' })).toHaveCount(0);
  expect(await markOf(user, wien)).toBeNull();
  await choose(page, file);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await said(page, 'Imported.');
  await expect(line(page, 'Marks and notes')).toHaveText('1 added, 1 changed');
  await fine(page);
  expect(await markOf(user, wien)).toMatchObject({ status: 'GOING', notes: 'Hotel at the station', isPrivate: true });
  expect(await markOf(user, lyon)).toMatchObject({ status: 'GOING', notes: 'Ana has the tickets' });
  expect(await prisma.userArtist.count({ where: { userId: user.id, artistId: lost.artistId } })).toBe(1);
  expect(await prisma.concert.count({ where: { eventUrl: extra.listing.event_url } }), 'only an admin adds concerts').toBe(0);

  await choose(page, file);
  await expect(page.getByText('All that can be imported from this file is here already.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Left out' })).toBeVisible();
});

test('a wrong file and a broken connection say what to do', async ({ page, allowErrors }) => {
  allowErrors(/400|Failed to load resource/);
  await open(page);
  const { file } = await download(page);
  const alert = page.getByRole('alert').filter({ hasText: /./ });
  await choose(page, 'Dear diary');
  await expect(alert).toHaveText('This is no backup from this app, or it is damaged. Choose the file you downloaded here.');
  await fine(page);
  await choose(page, { ...file, version: 3 });
  await expect(alert).toHaveText('This file is from a newer version of the app than this server has. Update the server first.');
  await page.route('**/api/settings/backup*', (route) => route.abort());
  await choose(page, file);
  await expect(alert).toHaveText("The server didn't answer. Try again.");
  await page.getByRole('button', { name: 'Download' }).click();
  await expect(alert).toHaveText("The server didn't answer. Try again.");
  await expect(page.getByRole('button', { name: 'Choose a file' })).toBeEnabled();
});

test('a broken import can be done again', async ({ page, user, allowErrors }) => {
  allowErrors(/Failed to load resource/);
  const wien = await concertId('Ashen Meridian', 'Wien');
  await prisma.userConcert.deleteMany({ where: { userId: user.id, concertId: wien } });
  await prisma.userConcert.create({ data: { userId: user.id, concertId: wien, status: 'GOING', createdAt: 1000, updatedAt: 1000 } });
  await prisma.userSetting.create({ data: { userId: user.id, key: 'MAP_PRIVACY_GLOBAL', value: 'false', valueType: 'bool', createdAt: 1000, updatedAt: 1000 } });
  await open(page);
  const { file } = await download(page);
  file.settings.MAP_PRIVACY_GLOBAL = { value: true, changedAt: 500 }; // there, no friend saw any mark
  await prisma.userConcert.deleteMany({ where: { userId: user.id, concertId: wien } });
  await choose(page, file);
  await expect(line(page, 'Marks and notes')).toHaveText('1 added');
  await expect(page.getByText('1 mark is private here: the file hides all of them from your friends')).toBeVisible();
  await page.route('**/api/settings/backup*', (route) => route.abort());
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Choose the same file again in a minute' })).toBeVisible();
  await page.unroute('**/api/settings/backup*');
  await choose(page, file);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await said(page, 'Imported.');
  expect(await markOf(user, wien)).toMatchObject({ status: 'GOING', isPrivate: true });
});

test.describe('for an admin', () => {
  test.use({ role: 'ADMIN' });
  test('concerts the server doesn’t know are added', async ({ page, user }) => {
    await open(page);
    await expect(page.getByText('Concerts this server doesn’t know are added, for everybody.')).toBeVisible();
    const { file } = await download(page);
    const extra = unknown(file);
    file.concerts.push(extra);
    file.marks.push({ concert: extra.name, status: 'GOING', notes: 'My first one', private: true, createdAt: 2000, updatedAt: 2000 });
    await choose(page, file);
    await expect(line(page, 'Concerts new to this server')).toHaveText('1 added');
    await expect(line(page, 'Marks and notes')).toHaveText('1 added');
    await fine(page);
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await said(page, 'Imported.');
    const concert = await prisma.concert.findFirstOrThrow({ where: { eventUrl: extra.listing.event_url } });
    expect(concert.venue).toBe('Salão Nove');
    expect(await markOf(user, concert.id)).toMatchObject({ status: 'GOING', notes: 'My first one', isPrivate: true });
  });
});
