import { expect, prisma, test } from './fixtures';

test.use({ role: 'ADMIN' });

const HOUR = 3600;

// One queue for everybody: a copy of this test at the same time would deliver Germany too.
test('an admin sees what the agent delivered and retries what was not written', async ({ page, user }, info) => {
  test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
  const now = Math.floor(Date.now() / 1000);
  const run = (name: string) => `${user.username}-${name}`;
  const batch = (id: string, hoursAgo: number, listings: number) => ({
    batchId: run(id), status: 'DONE' as const, received: listings, listings, payload: '', createdAt: now - hoursAgo * HOUR, finishedAt: now - hoursAgo * HOUR,
  });
  await prisma.ingestBatch.createMany({
    data: [
      // Two crawls of Germany: only the newer one counts. Austria was missed since.
      batch('old-de-p1', 15, 25), batch('old-de-p2', 15, 25), batch('old-de-p3', 15, 25),
      { ...batch('new-de-p1', 3, 25), finishedAt: now, result: JSON.stringify({ received: 25, new: 4 }) },
      { ...batch('new-de-p2', 3, 10), status: 'PARTIAL', received: 2, error: '2 of 10 not written: no such day (×2)' },
      // Page 3 was delivered late, page 1 a second time
      batch('new-de-p3-late', 3, 5), batch('new-de-p1-late', 3, 25),
      batch('old-at-p1', 72, 25),
    ],
  });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'Admin', exact: true }).click();
    await page.getByRole('link', { name: 'Deliveries' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Deliveries' })).toBeVisible();

    const count = async (label: string) => Number(await page.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd').innerText());
    expect(await count('Written')).toBeGreaterThanOrEqual(7);
    expect(await count('Partly written')).toBeGreaterThanOrEqual(1);
    await expect(page.getByText(/^Last page: Germany, page 1, written .+ \(25 concerts, 4 new\)\./)).toBeVisible();
    await expect(page.getByText(/^This server stores deliveries but doesn't write them/)).toBeVisible();

    // A retry of one concert the page's first run left: its "1 new" isn't the page's
    await prisma.ingestBatch.update({ where: { batchId: run('new-de-p1') }, data: { received: 1, result: JSON.stringify({ received: 1, new: 1 }) } });
    await page.reload();
    await expect(page.getByText(/^Last page: Germany, page 1, written .+ \(25 concerts\)\./)).toBeVisible();
    // Without a stored number of its concerts the page says none
    await prisma.ingestBatch.update({ where: { batchId: run('new-de-p1') }, data: { listings: null } });
    await page.reload();
    await expect(page.getByText(/^Last page: Germany, page 1, written [^()]+\./)).toBeVisible();
    await prisma.ingestBatch.update({ where: { batchId: run('new-de-p1') }, data: { listings: 25 } });
    await page.reload();

    const country = (name: string) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name }) });
    await expect(country('Germany')).toHaveText('Germanyabout 3 hours ago340');
    await expect(country('Austria')).toContainText('3 days ago, late');

    const failure = page.getByRole('listitem').filter({ hasText: '2 of 10 not written: no such day (×2)' });
    await expect(failure).toContainText('Germany, page 2 partly written about 3 hours ago');
    await page.getByRole('button', { name: /^Retry all \(\d+\)$/ }).click();
    await expect(page.getByText(/^Back in the queue: \d+$/)).toBeVisible();
    await expect(failure).toHaveCount(0);
    expect(await prisma.ingestBatch.findUniqueOrThrow({ where: { batchId: run('new-de-p2') } })).toMatchObject({ status: 'PENDING', attempts: 0, error: null });
  } finally {
    await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: run('') } } });
  }
});
