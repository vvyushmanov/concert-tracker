import { concertId, expect, mark, noSeriousProblems, opener, panel, pressMark, prisma, row, test, textUnderMarks } from './fixtures';

const LENSES = ['soon', 'near', 'saved', 'new'];

test('each quick view leaves as many concerts as its card says', async ({ page }) => {
  await page.goto('/');
  const rows = page.getByRole('article');
  const all = await rows.count();
  expect(all).toBeGreaterThan(20);
  for (const lens of LENSES) {
    const card = page.locator(`[data-lens=${lens}]`);
    const count = parseInt(await card.locator('b').innerText(), 10);
    expect(count, lens).toBeGreaterThan(0);
    expect(count, lens).toBeLessThan(all);
    await card.click();
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    await expect(rows, lens).toHaveCount(count);
    await card.click();
    await expect(rows).toHaveCount(all);
  }
});

test('the months count their concerts', async ({ page }) => {
  await page.goto('/');
  const months = page.getByRole('heading', { level: 3 }).filter({ hasText: /\d+ concerts?$/ });
  const counts = (await months.allInnerTexts()).map((t) => parseInt(t.match(/(\d+) concerts?$/)![1], 10));
  expect(counts.reduce((a, b) => a + b, 0)).toBe(await page.getByRole('article').count());
});

test('the search finds an artist and stays in the link', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Search').fill('glass cath');
  await expect(page).toHaveURL(/\?q=glass/);
  // Six dates of the tour and a festival.
  await expect(page.getByRole('article')).toHaveCount(7);
  await page.reload();
  await expect(page.getByLabel('Search')).toHaveValue('glass cath');
  await expect(page.getByRole('article')).toHaveCount(7);
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page).toHaveURL('/');
});

for (const [what, selector, writes] of [
  ['a quick view', '[data-lens=saved]', 'replaceState'],
  ['a concert', '[data-concert-open]', 'pushState'],
] as const) {
  test(`a tap while the page is just coming to life counts: ${what}`, async ({ page }) => {
    // Next.js puts its own functions in place of the history's when it starts to listen for
    // address changes. The page takes taps already: here is one right before that.
    await page.addInitScript(
      ({ selector, writes }) => {
        Object.defineProperty(history, writes, {
          configurable: true,
          get: () => History.prototype[writes],
          set: (value) => {
            document.querySelector<HTMLElement>(selector)!.click();
            Object.defineProperty(history, writes, { value, writable: true, configurable: true });
          },
        });
      },
      { selector, writes }
    );
    await page.goto('/');
    if (what === 'a concert') {
      await expect(page).toHaveURL(/\?concert=\d+$/);
      await expect(panel(page)).toBeVisible();
      await page.goBack();
      await expect(panel(page)).toBeHidden();
      await expect(page).toHaveURL('/');
    } else {
      await expect(page).toHaveURL('/?lens=saved');
      await expect(page.locator(selector)).toHaveAttribute('aria-pressed', 'true');
    }
  });
}

test('filters by country', async ({ page, isMobile }) => {
  await page.goto('/');
  if (isMobile) await page.getByRole('button', { name: /^Filters/ }).click();
  const chip = page.getByRole('group', { name: 'Countries' }).getByRole('button', { name: /^Turkey/ });
  const count = parseInt((await chip.innerText()).replace(/\D/g, ''), 10);
  await chip.click();
  if (isMobile) await page.getByRole('button', { name: `Show ${count} concerts` }).click();
  await expect(page.getByRole('article')).toHaveCount(count);
  for (const text of await page.getByRole('article').allInnerTexts()) expect(text).toContain('TR');
  await page.getByRole('button', { name: 'Remove filter Turkey' }).click();
  await expect(page).toHaveURL('/');
});

test('Back closes the panel and leaves the list where it was', async ({ page }) => {
  await page.goto('/');
  const concert = row(page, 'The Quiet Machinery', 'Amsterdam');
  await concert.scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => scrollY);
  await opener(concert).click();
  await expect(page).toHaveURL(/\?concert=\d+$/);
  await expect(panel(page)).toBeVisible();
  await page.goBack();
  await expect(panel(page)).toBeHidden();
  await expect(page).toHaveURL('/');
  expect(Math.abs((await page.evaluate(() => scrollY)) - y)).toBeLessThan(5);
});

test("the panel leads to the tour's other dates", async ({ page }) => {
  await page.goto(`/?concert=${await concertId('Glass Cathedral', 'Wien')}`);
  const dates = panel(page).getByRole('region', { name: 'All 6 dates of this tour' }).getByRole('button');
  await expect(dates).toHaveCount(6);
  await dates.filter({ hasText: 'Athens' }).click();
  await expect(page).toHaveURL(`/?concert=${await concertId('Glass Cathedral', 'Athens')}`);
  await expect(panel(page).getByRole('definition').getByText('Athens, Greece')).toBeVisible();
});

/** An answer that waits: `await it.until` in the route, `it.go()` in the test. */
const hold = () => {
  let go = () => {};
  return { until: new Promise<void>((done) => (go = done)), go: () => go() };
};

test('an answer for the concert before never shows in the panel', async ({ page }) => {
  // The panel gives up on the request a moment after it shows the next concert. This is that moment, for good.
  await page.addInitScript(() => void (AbortController.prototype.abort = () => {}));
  const [first, next] = [await concertId('Glass Cathedral', 'Wien'), await concertId('Glass Cathedral', 'Athens')];
  const load = hold();
  await page.route(`**/api/concerts/${first}`, async (route) => {
    await load.until;
    await route.continue();
  });
  await page.goto('/');
  const [before, after] = [row(page, 'Glass Cathedral', 'Wien'), row(page, 'Glass Cathedral', 'Athens')];
  const open = panel(page);
  await opener(before).click();
  await expect(open.getByText('Loading the concert…')).toBeVisible();
  await open.getByRole('button', { name: 'Close details' }).click();
  await opener(after).click();
  await expect(open.getByRole('definition').getByText('Athens, Greece')).toBeVisible();
  // Marked elsewhere: the row shows it as soon as the late answer is there.
  await expect(mark(before, 'Going')).toHaveAttribute('aria-pressed', 'false');
  expect((await page.request.patch(`/api/concerts/${first}`, { data: { status: 'GOING' } })).ok()).toBe(true);
  load.go();
  await expect(mark(before, 'Going')).toHaveAttribute('aria-pressed', 'true');
  await expect(open.getByRole('definition').getByText('Athens, Greece')).toBeVisible();
  await expect(page).toHaveURL(`/?concert=${next}`);
});

test('a save that ends late leaves the next concert alone', async ({ page }) => {
  const first = await concertId('Glass Cathedral', 'Wien');
  const save = hold();
  await page.route(`**/api/concerts/${first}`, async (route) => {
    if (route.request().method() === 'PATCH') await save.until;
    await route.continue();
  });
  await page.goto('/');
  const before = row(page, 'Glass Cathedral', 'Wien');
  await opener(before).click();
  const open = panel(page);
  await open.getByLabel('Your notes').fill('Hostel booked');
  await open.getByRole('button', { name: 'Save note' }).click();
  await expect(open.getByRole('button', { name: 'Saving…' })).toBeVisible();
  await open.getByRole('button', { name: 'Close details' }).click();
  await opener(row(page, 'Glass Cathedral', 'Athens')).click();
  await expect(open.getByRole('definition').getByText('Athens, Greece')).toBeVisible();
  // Marked elsewhere: the row shows it as soon as the save has ended.
  expect((await page.request.patch(`/api/concerts/${first}`, { data: { status: 'GOING' } })).ok()).toBe(true);
  save.go();
  await expect(mark(before, 'Going')).toHaveAttribute('aria-pressed', 'true');
  await expect(open.getByRole('definition').getByText('Athens, Greece')).toBeVisible();
  await expect(open.getByLabel('Your notes')).toHaveValue('');
  await expect(open.getByText('Note saved')).toHaveCount(0);
});

for (const order of ['before', 'after'] as const) test(`a note is there whose save ends ${order} its concert, opened again, has loaded`, async ({ page }) => {
  const id = await concertId('Glass Cathedral', 'Wien');
  await page.goto(`/?concert=${id}`);
  const open = panel(page);
  const note = open.getByLabel('Your notes');
  await note.fill('Hostel booked');
  const [save, load] = [hold(), hold()];
  await page.route(`**/api/concerts/${id}`, async (route) => {
    await (route.request().method() === 'PATCH' ? save : load).until;
    await route.continue();
  });
  await open.getByRole('button', { name: 'Save note' }).click();
  await expect(open.getByRole('button', { name: 'Saving…' })).toBeVisible();
  await open.getByRole('button', { name: 'Close details' }).click();
  await opener(row(page, 'Glass Cathedral', 'Wien')).click();
  if (order === 'before') {
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
    save.go();
    await (await saved).finished();
    await expect(open.getByText('Loading the concert…')).toBeVisible();
    load.go();
  } else {
    load.go();
    await expect(note).toHaveValue('');
    save.go();
  }
  await expect(note).toHaveValue('Hostel booked');
  await expect(open.getByRole('button', { name: 'Save note' })).toHaveCount(0);
});

test('a note taken back while it is being saved stays taken back', async ({ page }) => {
  const id = await concertId('Glass Cathedral', 'Wien');
  await page.goto(`/?concert=${id}`);
  const open = panel(page);
  await open.getByLabel('Your notes').fill('Hostel booked');
  const save = hold();
  await page.route(`**/api/concerts/${id}`, async (route) => {
    await save.until;
    await route.continue();
  });
  await open.getByRole('button', { name: 'Save note' }).click();
  await expect(open.getByRole('button', { name: 'Saving…' })).toBeVisible();
  await open.getByRole('button', { name: 'Undo changes' }).click();
  save.go();
  // The server has the note, the user doesn't want it: that can be saved, too.
  await expect(open.getByRole('button', { name: 'Save note' })).toBeEnabled();
  await expect(open.getByLabel('Your notes')).toHaveValue('');
});

for (const [when, dates] of [
  ['to come or on', [[1, 3, 'tomorrow'], [0, 0, 'today'], [0, 2, 'on now'], [-2, 1, 'on now']]],
  ['on its last day or over', [[-2, 0, 'on now'], [-3, -1, 'yesterday'], [-5, -5, '5 days ago']]],
] as const) test(`the panel says how far off a concert is, and of one of several days when it is on: ${when}`, async ({ page }) => {
  await page.goto('/');
  const today = await page.evaluate(() => Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()) / 1000);
  const id = await concertId('Glass Cathedral', 'Wien');
  let days = [0, 0];
  await page.route(`**/api/concerts/${id}`, async (route) => {
    const answer = await route.fetch();
    const [dateStart, dateEnd] = days.map((d) => today + d * 86400);
    await route.fulfill({ response: answer, json: { ...(await answer.json()), dateStart, dateEnd } });
  });
  for (const [first, last, said] of dates) {
    days = [first, last];
    await page.goto(`/?concert=${id}`);
    await expect(panel(page).getByRole('definition').first(), `from day ${first} to ${last}`).toContainText(said);
  }
});

test('"Mark all as seen" empties the New view', async ({ page }) => {
  await page.goto('/');
  const fresh = page.locator('[data-lens=new]');
  await expect(row(page, 'Glass Cathedral', 'Athens').getByText('Extra date').filter({ visible: true })).toHaveCount(1);
  await fresh.click();
  await page.getByRole('button', { name: 'Mark all as seen' }).click();
  await expect(page.getByText(/^\d+ concerts marked as seen$/)).toBeVisible();
  await expect(fresh.locator('b')).toHaveText('0');
  await page.reload();
  await expect(fresh.locator('b')).toHaveText('0');
});

const unfollowSaintVoltage = (user: { id: number }) => prisma.userArtist.deleteMany({ where: { userId: user.id, artist: { name: 'Saint Voltage' } } });

test('a marked concert stays when none of its artists is followed, and says so', async ({ page, user }) => {
  await unfollowSaintVoltage(user);
  await page.goto('/');
  const marked = row(page, 'Saint Voltage', 'Paris');
  await expect(marked.getByText('None of your artists')).toBeVisible();
  await expect(row(page, 'Saint Voltage', 'Berlin'), 'the same tour, not marked').toHaveCount(0);
  await expect(page.getByText('None of your artists'), 'only that one').toHaveCount(1);
  expect(await textUnderMarks(page)).toEqual([]);
  await noSeriousProblems(page);

  await opener(marked).click();
  const note = panel(page).getByRole('note');
  await expect(note).toContainText('stays saved because you marked it');
  await pressMark(page, mark(panel(page), 'Interested'));
  await expect(note, 'the mark taken off in the panel').toHaveCount(0);
  await pressMark(page, mark(panel(page), 'Interested'));
  await expect(note).toBeVisible();
  await page.goto(`/concerts/${await concertId('Saint Voltage', 'Paris')}`);
  await expect(page.getByRole('note')).toContainText('No artist you follow is in the line-up');
});

test('a marked concert none of whose artists is followed leaves the list once the mark is taken off', async ({ page, user }) => {
  await unfollowSaintVoltage(user);
  const marked = row(page, 'Saint Voltage', 'Paris');
  await page.goto('/');
  await pressMark(page, mark(marked, 'Interested'));
  await expect(marked.getByText('None of your artists')).toHaveCount(0);
  await page.reload();
  await expect(row(page, 'Glass Cathedral', 'Athens')).toBeVisible();
  await expect(marked, 'without the mark nothing keeps it').toHaveCount(0);
});

test('a user who follows nobody sees what they marked, on every list', async ({ page, user }) => {
  await prisma.userArtist.deleteMany({ where: { userId: user.id } });
  await page.goto('/');
  await expect(page.getByRole('article')).toHaveCount(5);
  await expect(page.getByText('None of your artists')).toHaveCount(5);
  await page.goto('/calendar');
  await expect(page.getByRole('heading', { name: 'Upcoming Concerts (5)' })).toBeVisible();
  await page.goto('/map');
  await expect(page.getByText('5 concerts found')).toBeAttached();

  await prisma.userConcert.deleteMany({ where: { userId: user.id } });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No matching concerts yet' })).toBeVisible();
});

test('a concert the source dropped says so', async ({ page }) => {
  await page.goto('/');
  const gone = row(page, 'Saint Voltage', 'Lyon');
  await expect(gone.getByText('No longer listed')).toBeVisible();
  await opener(gone).click();
  await expect(panel(page).getByRole('note')).toContainText('the site it was on no longer lists this concert');
});
