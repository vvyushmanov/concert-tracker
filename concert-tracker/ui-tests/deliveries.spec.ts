import { randomUUID } from 'node:crypto';
import type { JobOutcome } from '@prisma/client';
import { expect, lightInTheDark, noSeriousProblems, prisma, test } from './fixtures';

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

test('an admin gets from there to the dashboards and the alerts', async ({ page }) => {
  await page.goto('/admin/ingest');
  const links = page.getByRole('navigation', { name: 'Monitoring' }).getByRole('link');
  await expect(links).toHaveText(['Dashboard', 'Alerts']);
  await expect(links.first()).toHaveAttribute('href', 'https://grafana.example/d/one');
  await expect(links.last()).toHaveAttribute('target', '_blank');
});

// The coordinates are left to pages.spec.ts: it opens this page at the same time.
test('an admin sees how the background jobs are doing', async ({ page, user }, info) => {
  test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
  const now = Math.floor(Date.now() / 1000);
  const run = (job: string, outcome: JobOutcome, endedAgo: number, took: number, more = {}) => ({
    job, outcome, startedBy: 'schedule', startedAt: now - endedAgo - took, finishedAt: outcome === 'RUNNING' ? null : now - endedAgo, ...more,
  });
  const jobs = ['metadata', 'data-sanity', 'delisted', 'flights', 'news', 'look-again', 'exchange-rates'];
  const scope = `artist-${user.id}-ui`;
  const artist = await prisma.artist.create({ data: { name: `${user.username} waits`, createdAt: now, updatedAt: now } });
  /** Who the artist is, says MusicBrainz. null: it is still thinking. */
  const musicbrainz = (mbid: string | null) => page.request.post(`${process.env.SPOTIFY_API_URL}/musicbrainz`, { data: { name: artist.name, mbid } });
  await prisma.jobRun.deleteMany({ where: { job: { in: jobs }, scope: null } });
  try {
    await page.goto('/admin/ingest');
    const section = page.getByRole('region', { name: 'Background jobs' });
    const job = (name: string) => section.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) });
    await expect(job('Artist metadata')).toContainText('No run yet');
    await expect(job('Plays from Spotify')).toBeVisible();

    await prisma.jobRun.createMany({
      data: [
        run('metadata', 'DONE', 26 * HOUR, 60),
        run('metadata', 'PARTIAL', 2 * HOUR, 36 * 60, { summary: '3 MBID(s) found', error: 'MusicBrainz: 4 call(s) failed' }),
        run('data-sanity', 'DONE', 3 * HOUR, 2, { summary: '2 likely duplicates' }),
        run('delisted', 'FAILED', 3 * HOUR, 75 * 60, { error: 'no such table' }),
        run('look-again', 'DONE', 4 * HOUR, 120, { summary: '7 concerts of 2 artists: 7 there' }),
        run('flights', 'INTERRUPTED', 5 * HOUR, HOUR),
        run('flights', 'RUNNING', 0, 600),
        run('news', 'DONE', 2 * HOUR, 1, { summary: '2 message(s) for 5 user(s)' }),
        run('exchange-rates', 'DONE', 2 * HOUR, 1, { summary: '40 currencies' }),
        // A minute ahead: other tests start such runs too, and the page shows the latest
        run('metadata', 'FAILED', -120, 60, { scope, startedBy: 'user', error: `no artist ${scope}` }),
      ],
    });
    await page.reload();
    const metadata = job('Artist metadata');
    await expect(metadata).toContainText('Partly done about 2 hours ago, took 36 min');
    await expect(metadata).toContainText('3 MBID(s) found');
    await expect(metadata).toContainText('MusicBrainz: 4 call(s) failed');
    await expect(metadata).toContainText('Last good run 1 day ago');
    await expect(metadata).toContainText(/\d+ artists? not looked up yet/);
    await expect(metadata).not.toContainText(scope);
    const limited = job('Metadata of one artist or user');
    await expect(limited).toContainText('Failed');
    await expect(limited).toContainText(`no artist ${scope}`);
    await expect(limited).not.toContainText('good run');
    await expect(job('Data check')).toHaveText('Data checkDone about 3 hours ago, took 2 s2 likely duplicates');
    await expect(job('Vanished concerts')).toHaveText('Vanished concertsFailed about 3 hours ago, took 1 h 15 minno such tableNo good run yet');
    await expect(job('Messages to users')).toHaveText('Messages to usersDone about 2 hours ago, took 1 s2 message(s) for 5 user(s)');
    await expect(job('Pages of found concerts')).toHaveText('Pages of found concertsDone about 4 hours ago, took 2 min7 concerts of 2 artists: 7 there');
    await expect(job('Exchange rates')).toHaveText('Exchange ratesDone about 2 hours ago, took 1 s40 currencies');
    await expect(job('Flights')).toContainText('Interrupted, started about 6 hours ago');
    await expect(job('Flights')).toContainText('The server was restarted during a run that started 10 minutes ago'); // not one of this server

    // One that is: it waits for MusicBrainz's answer (tests/fake-spotify.ts). A row that a restart has left behind doesn't hide it
    await prisma.jobRun.create({ data: run('metadata', 'RUNNING', 0, HOUR) });
    await musicbrainz(null);
    await expect(async () => { // 409 while another test's run for one user is at work
      expect((await page.request.post('/api/admin/metadata/refresh')).status()).toBe(202);
    }).toPass();
    await expect(async () => {
      await page.reload();
      await expect(metadata).toContainText(/Running now, started less than a minute ago: step 1 of 4, looking for artists on MusicBrainz: \d+ of \d+ artists, 0 found/, { timeout: 500 });
    }).toPass();
    await page.goto('/admin/settings');
    const maintenance = page.getByRole('region', { name: 'Maintenance' });
    await expect(maintenance.getByText(/^\d+ of \d+ artists, 0 found\./)).toBeVisible();
    const mbid = randomUUID();
    await musicbrainz(mbid);
    await expect(maintenance.getByText('Last refresh: Done just now')).toBeVisible({ timeout: 20_000 }); // it asks every 5 s
    await expect(maintenance.getByText(/^1 MBID\(s\) found/)).toBeVisible();
    expect(await prisma.artist.findUniqueOrThrow({ where: { id: artist.id } })).toMatchObject({ mbid, mbidSource: 'musicbrainz' });
  } finally {
    await musicbrainz(randomUUID()); // it doesn't outlive the test
    await prisma.jobRun.deleteMany({ where: { job: { in: jobs }, OR: [{ scope: null }, { scope }] } });
    await prisma.artist.delete({ where: { id: artist.id } });
  }
});

test('an admin merges the concerts that are one show, after a look at them', async ({ page, user, allowErrors }, info) => {
  test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
  allowErrors(/status of 409/); // one writer at a time: refused while another test restores a backup, merges or regroups
  const now = Math.floor(Date.now() / 1000);
  const { cityMappingId, countryId } = await prisma.concert.findFirstOrThrow({ select: { cityMappingId: true, countryId: true } });
  const number = 700_000_000 + user.id * 10;
  const concert = (n: number, venue: string, performers: string[]) => prisma.concert.create({
    data: {
      eventName: `${performers.join(' + ')} ${user.username}`, eventUrl: `https://en.concerts-metal.com/concert_-_ui-${number + n}.html`,
      dateStart: 2_145_916_800, dateEnd: 2_145_916_800, venue, cityMappingId, countryId, performers: JSON.stringify(performers),
      ticketLinks: '[]', createdAt: now, updatedAt: now,
      sources: { create: { sourceId: `cm:${number + n}`, eventUrl: `https://en.concerts-metal.com/concert_-_ui-${number + n}.html`, lastSeenAt: now } },
    },
  });
  const [old, later] = [await concert(1, 'TBD', ['Rusty Anvil']), await concert(2, 'Anvil Hall', ['Rusty Anvil', 'Ember'])];
  const newer: number[] = [];
  await prisma.userConcert.create({ data: { userId: user.id, concertId: later.id, status: 'GOING', createdAt: now, updatedAt: now } });
  await prisma.jobRun.deleteMany({ where: { job: 'duplicates' } });
  try {
    await page.goto('/admin/ingest');
    const section = page.getByRole('region', { name: 'Stored more than once' });
    await expect(section).toContainText('Nothing waits for a merge.');

    // The run after a crawl has found too many
    await prisma.jobRun.create({ data: { job: 'duplicates', outcome: 'PARTIAL', startedBy: 'schedule', startedAt: now - 60, finishedAt: now - 59, error: 'None was merged' } });
    await page.reload();
    const show = section.getByRole('listitem').filter({ has: page.getByRole('listitem') }).filter({ hasText: user.username });
    await expect(show).toContainText(`2038-01-01, Anvil Hall`);
    await expect(show.getByRole('link', { name: old.eventName })).toHaveAttribute('href', old.eventUrl);
    await expect(show.getByRole('listitem')).toHaveText([`${old.eventName} at TBD (#${old.id})`, `${later.eventName} at Anvil Hall (#${later.id})`]);
    await noSeriousProblems(page); // with a list: pages.spec.ts sees none
    expect(await lightInTheDark(page)).toEqual([]);

    // Meanwhile a crawl brings another one: it isn't merged before somebody has seen it
    for (const [n, venue] of [[3, 'TBD'], [4, 'Cellar']] as const) newer.push((await concert(n, venue, ['Late Comer'])).id);
    const button = section.getByRole('button', { name: /^Merge all \(\d+\)$/ });
    const merge = () => expect(async () => {
      await button.click();
      await expect(section.getByRole('status')).not.toBeEmpty();
      await expect(section.getByRole('status')).not.toContainText('The app is writing concerts', { timeout: 100 });
    }).toPass();
    await merge();
    await expect(section.getByRole('status')).toHaveText(/^(\d+) of \1 show\(s\) merged\. 1 have changed since the list was made, or are new$/);
    await expect(show).toHaveCount(1);
    await expect(show).toContainText('Late Comer');
    await expect(button).toHaveText('Merge all (1)');
    await noSeriousProblems(page); // the answer in red
    await merge();
    await expect(section.getByRole('status')).toHaveText('1 of 1 show(s) merged');
    await expect(section).toContainText('Nothing waits for a merge.');
    await noSeriousProblems(page); // and in green

    await page.goto(`/concerts/${later.id}`); // an old link
    await expect(page).toHaveURL(new RegExp(`/concerts/${old.id}$`));
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Rusty Anvil + Ember');
    await expect(page.getByRole('button', { name: /^Going: / })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    const ids = { in: [old.id, later.id, ...newer] };
    await prisma.userConcert.deleteMany({ where: { concertId: ids } });
    await prisma.concert.deleteMany({ where: { id: ids } });
    await prisma.jobRun.deleteMany({ where: { job: 'duplicates' } });
  }
});

// The cities of everybody, too: the test presses the button for its own only
test('an admin sees how the cities would be regrouped, and only the button does it', async ({ page, allowErrors }, info) => {
  test.skip(info.project.name !== 'desktop' || info.repeatEachIndex > 0, 'one at a time');
  allowErrors(/status of 409/); // one writer at a time: refused while another test restores a backup, merges or regroups
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { code: 'fr' } });
  const city = async (name: string, latitude: number, longitude: number) => {
    const { id: cityNormalizedId } = await prisma.cityNormalized.create({ data: { normalizedCity: name, countryId, ...stamps } });
    return prisma.cityMapping.create({ data: { originalCity: name, countryId, cityNormalizedId, latitude, longitude, source: 'geocoded', ...stamps } });
  };
  const lille = await city('Lille', 50.633, 3.058);
  const roubaix = await city('Roubaix', 50.694, 3.174);
  try {
    await page.route('**/api/admin/cities', (route) => {
      const { keys } = route.request().postDataJSON() as { keys: string[] };
      return route.continue({ postData: JSON.stringify({ keys: keys.filter((key) => key.endsWith(`:${roubaix.id}`)) }) });
    });
    await page.goto('/admin/ingest');
    const section = page.getByRole('region', { name: 'Cities' });
    await section.getByText(/^Suburbs that join their city/).click();
    const line = section.getByRole('listitem').filter({ hasText: 'Roubaix (fr)' });
    await expect(line).toHaveText('Roubaix (fr): Roubaix → Lille, 0 concerts, 11 km, a suburb of Lille');
    await expect(section.getByRole('link', { name: 'GeoNames' })).toHaveAttribute('href', 'https://www.geonames.org');
    expect((await prisma.cityMapping.findUniqueOrThrow({ where: { id: roubaix.id } })).cityNormalizedId).toBe(roubaix.cityNormalizedId); // nothing by itself
    await noSeriousProblems(page);
    expect(await lightInTheDark(page)).toEqual([]);

    await expect(async () => {
      await section.getByRole('button', { name: /^Regroup \(\d+ moved\)$/ }).click();
      await expect(section.getByRole('status')).toContainText('1 spelling(s) moved', { timeout: 2000 });
    }).toPass();
    await expect(line).toHaveCount(0);
    expect((await prisma.cityMapping.findUniqueOrThrow({ where: { id: roubaix.id } })).cityNormalizedId).toBe(lille.cityNormalizedId);
  } finally {
    await prisma.cityMapping.deleteMany({ where: { id: { in: [lille.id, roubaix.id] } } });
    await prisma.cityNormalized.deleteMany({ where: { id: { in: [lille.cityNormalizedId, roubaix.cityNormalizedId] } } });
    await prisma.jobRun.deleteMany({ where: { job: 'cities' } });
  }
});
