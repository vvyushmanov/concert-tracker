import type { Page } from '@playwright/test';
import { concertId, expect, mark, ofTheirArtists, opener, panel, pressMark, prisma, row, test, textUnderMarks, type Account } from './fixtures';

const ON = 'true';
const OFF = 'false';
/** To another page by a link, as a user goes: no reload. */
const toCalendar = async (page: Page) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Calendar' }).click();
  await expect(page).toHaveURL('/calendar');
};

test('a mark is set, moved, and taken off again', async ({ page }) => {
  await page.goto('/');
  const concert = row(page, 'Saint Voltage', 'Berlin');
  await pressMark(page, mark(concert, 'Interested'));
  await expect(mark(concert, 'Interested')).toHaveAttribute('aria-pressed', ON);
  await pressMark(page, mark(concert, 'Going'));
  await expect(mark(concert, 'Going')).toHaveAttribute('aria-pressed', ON);
  await expect(mark(concert, 'Interested')).toHaveAttribute('aria-pressed', OFF);
  await page.reload();
  await expect(mark(concert, 'Going')).toHaveAttribute('aria-pressed', ON);
  await pressMark(page, mark(concert, 'Going'));
  await page.reload();
  await expect(mark(concert, 'Going')).toHaveAttribute('aria-pressed', OFF);
});

/** Holds the saves back until `release()`. */
async function holdSaves(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/concerts/*', async (route) => {
    if (route.request().method() === 'PATCH') await held;
    await route.continue();
  });
  return () => release();
}

test('a mark pressed while the page is just coming to life stays', async ({ page }) => {
  // The page takes taps a little before its effects run. The report of the visit is one of
  // them: here is a tap right before that.
  await page.addInitScript(() => {
    const { fetch } = window;
    window.fetch = (...args) => {
      if (String(args[0]).endsWith('/api/visits')) {
        window.fetch = fetch;
        document.querySelector<HTMLElement>('[aria-label^="Going: Saint Voltage, Berlin"]')!.click();
      }
      return fetch(...args);
    };
  });
  const release = await holdSaves(page);
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await page.goto('/');
  const going = mark(row(page, 'Saint Voltage', 'Berlin'), 'Going');
  await expect(going).toHaveAttribute('aria-pressed', ON);
  release();
  expect((await saved).ok(), 'the mark is saved').toBe(true);
  await expect(going).toHaveAttribute('aria-pressed', ON);
});

test('a mark saved while the visit is being recorded is not refused', async ({ page, user }) => {
  // Both change what belongs to the user, and the database refuses the one that comes second
  // (lib/retryWrite.ts). Not every pair meets: enough of them do.
  const marked = await prisma.userConcert.findMany({ where: { userId: user.id }, select: { concertId: true } });
  const concerts = await prisma.concert.findMany({ where: { id: { notIn: marked.map((m) => m.concertId) } }, select: { id: true }, take: 30 });
  let loadedAt = user.lastLoadAt!; // a later one every time, or nothing changes
  for (const { id } of concerts) {
    const [save] = await Promise.all([
      page.request.patch(`/api/concerts/${id}`, { data: { status: 'GOING' } }),
      ...[1, 2, 3, 4].map(() => page.request.post('/api/visits', { data: { loadedAt: ++loadedAt } })),
    ]);
    expect(save.status(), `the mark on concert ${id}`).toBe(200);
  }
  expect(await prisma.userConcert.count({ where: { userId: user.id, status: 'GOING', concertId: { in: concerts.map((c) => c.id) } } })).toBe(concerts.length);
});

test('a mark stays when the list is loaded again while it is being saved', async ({ page }) => {
  await page.goto('/');
  const release = await holdSaves(page);
  const going = mark(row(page, 'Saint Voltage', 'Berlin'), 'Going');
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await going.click();
  const list = page.waitForResponse((r) => r.request().headers()['rsc'] === '1' && new URL(r.url()).pathname === '/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Concerts' }).click();
  await (await list).finished();
  release();
  expect((await saved).ok(), 'the mark is saved').toBe(true);
  await expect(going).toHaveAttribute('aria-pressed', ON);
});

test('a mark is there after leaving the page and coming Back', async ({ page }) => {
  await page.goto('/');
  const concert = row(page, 'Saint Voltage', 'Berlin');
  await pressMark(page, mark(concert, 'Interested'));
  await toCalendar(page);
  await page.goBack();
  await expect(mark(concert, 'Interested')).toHaveAttribute('aria-pressed', ON);
});

test('so is one that was still being saved', async ({ page }) => {
  await page.goto('/');
  const release = await holdSaves(page);
  const concert = row(page, 'Saint Voltage', 'Berlin');
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await mark(concert, 'Going').click();
  await toCalendar(page);
  await page.goBack();
  release();
  await saved;
  await expect(mark(concert, 'Going')).toHaveAttribute('aria-pressed', ON);
});

test('a mark that could not be saved goes back, with a message', async ({ page, allowErrors }) => {
  allowErrors(/500|Failed to save/);
  await page.goto('/');
  await page.route('**/api/concerts/*', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: { error: 'no' } }) : route.continue()));
  const concert = row(page, 'Saint Voltage', 'Berlin');
  await mark(concert, 'Going').click();
  await expect(page.getByRole('alert').filter({ hasText: /save/i }).first()).toBeVisible();
  await expect(mark(concert, 'Going')).toHaveAttribute('aria-pressed', OFF);
});

test('a change the server does not know is refused, not taken for saved', async ({ page, user }) => {
  const id = await concertId('Saint Voltage', 'Berlin');
  // What the star of a tab from before Interested / Going sends
  const answer = await page.request.patch(`/api/concerts/${id}`, { data: { interested: true } });
  expect(answer.status()).toBe(400);
  expect(await prisma.userConcert.count({ where: { userId: user.id, concertId: id } })).toBe(0);
});

test('the panel and its row show the same mark, and a note is kept', async ({ page }) => {
  await page.goto('/');
  const concert = row(page, 'Saint Voltage', 'Berlin');
  await opener(concert).click();
  const open = panel(page);
  await pressMark(page, mark(open, 'Going'));
  await expect(mark(open, 'Going')).toHaveAttribute('aria-pressed', ON);
  await open.getByLabel('Your notes').fill('Hostel booked');
  await open.getByRole('button', { name: 'Save note' }).click();
  await expect(open.getByText('Note saved')).toBeVisible();
  await open.getByRole('button', { name: 'Close details' }).click();
  await expect(open).toBeHidden();
  await expect(mark(concert, 'Going')).toHaveAttribute('aria-pressed', ON);
  await page.reload();
  await opener(concert).click();
  await expect(open.getByLabel('Your notes')).toHaveValue('Hostel booked');
});

/** A set mark is wider than an unset one: on a phone it once covered the ticket price (#107). */
for (const view of ['timeline', 'tours']) {
  test(`set marks leave the text alone: ${view}`, async ({ page, isMobile, user }) => {
    await markEverything(user);
    await page.goto(`/?view=${view}`);
    if (view === 'tours') {
      const closed = page.getByRole('button', { name: /^Show \d+ dates|^Show the dates/ });
      while (await closed.count()) await closed.first().click();
    }
    expect(await page.locator('button[aria-pressed=true]', { hasText: 'Going' }).count()).toBeGreaterThan(30);
    for (const width of isMobile ? [430, 390, 360] : [1440, 1024, 768]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await textUnderMarks(page), `${width} px`).toEqual([]);
    }
  });
}

async function markEverything(user: Account) {
  const stamps = { createdAt: 1, updatedAt: 1 };
  await prisma.userConcert.deleteMany({ where: { userId: user.id } });
  const concerts = await prisma.concert.findMany({ where: ofTheirArtists(user), select: { id: true } });
  await prisma.userConcert.createMany({ data: concerts.map((c) => ({ userId: user.id, concertId: c.id, status: 'GOING' as const, ...stamps })) });
}
