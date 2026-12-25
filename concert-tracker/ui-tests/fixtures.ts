/**
 * What every UI test starts from: `import { test, expect } from './fixtures'`.
 *
 * `user`   A user of this test's own, a copy of the seed's admin: the artists they follow, the
 *          countries, the home city, the marks. Tests run at the same time, so one that changes
 *          the shared user would break another.
 * `page`   Signed in as that user. The test fails on an error in the browser's console and on a
 *          request that leaves this machine. Map tiles, Google Maps, Google Calendar and Aviasales get an answer from here.
 */
import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import { PrismaClient, type User } from '@prisma/client';
import { hashSync } from 'bcryptjs';

export { expect };
export const prisma = new PrismaClient();

const PASSWORD = 'ui-test';
// The cheapest rounds: this only has to be a valid hash.
const HASH = hashSync(PASSWORD, 4);
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

export interface Account extends User {
  password: string;
}

let addresses = 0;
let made = 0;
/** A copy of the seed's admin under a new name. */
export async function createUser(worker: number, role: 'USER' | 'ADMIN' = 'USER'): Promise<Account> {
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const like = await prisma.user.findUniqueOrThrow({
    where: { username: 'admin' },
    include: { artists: true, concerts: true, settings: true, activeCountries: true },
  });
  const user = await prisma.user.create({
    data: { username: `ui-${worker}-${process.pid}-${++made}`, hashedPassword: HASH, role, lastLoadAt: like.lastLoadAt, seenUntil: like.seenUntil, ...stamps },
  });
  const own = <T extends { id: number; userId: number }>(rows: T[]) => rows.map(({ id: _, ...row }) => ({ ...row, userId: user.id }));
  await prisma.$transaction([
    prisma.userArtist.createMany({ data: own(like.artists) }),
    prisma.userConcert.createMany({ data: own(like.concerts) }),
    prisma.userSetting.createMany({ data: own(like.settings) }),
    prisma.userActiveCountry.createMany({ data: own(like.activeCountries) }),
  ]);
  return { ...user, password: PASSWORD };
}

/** Signs in without the form (sign-in.spec.ts tests that one). As somebody else: first `page.goto('about:blank')`, or an answer still underway may bring the first one back. */
export async function signIn(context: BrowserContext, user: Account) {
  await context.clearCookies();
  const { csrfToken } = await (await context.request.get('/api/auth/csrf')).json();
  await context.request.post('/api/auth/callback/credentials', { form: { csrfToken, username: user.username, password: user.password } });
  const session = await (await context.request.get('/api/auth/session')).json();
  expect(session?.user?.username, 'signed in').toBe(user.username);
}

interface Options {
  /** `test.use({ role: 'ADMIN' })` for the admin pages. */
  role: 'USER' | 'ADMIN';
  /** `test.use({ signedIn: false })` starts signed out. */
  signedIn: boolean;
}
interface Fixtures {
  user: Account;
  /** Errors the test expects: `allowErrors(/500/)`. Any other fails it. */
  allowErrors: (pattern: RegExp) => void;
  allowed: RegExp[];
}

/** The requests of a page that have no answer yet (`endSession`). */
const underway = new WeakMap<Page, Set<Request>>();

export const test = base.extend<Options & Fixtures>({
  role: ['USER', { option: true }],
  signedIn: [true, { option: true }],
  user: async ({ role }, use, info) => {
    // Left in the database: a request of the page may still be writing to it. The next run
    // clears them out (global-setup.ts).
    await use(await createUser(info.parallelIndex, role));
  },
  // An address of the test's own (X-Forwarded-For, as a proxy sends it): the failed sign-ins of one
  // test never make another wait (lib/signInLimit.ts).
  extraHTTPHeaders: async ({}, use, info) => use({ 'x-forwarded-for': `ui-${info.parallelIndex}-${process.pid}-${++addresses}` }),
  allowed: async ({}, use) => use([]),
  allowErrors: async ({ allowed }, use) => use((pattern) => void allowed.push(pattern)),
  context: async ({ context, baseURL }, use) => {
    const outside: string[] = [];
    await context.route(
      (url) => /^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL!).origin,
      (route) => {
        const url = new URL(route.request().url());
        if (url.hostname.endsWith('.tile.openstreetmap.org')) return route.fulfill({ contentType: 'image/png', body: DOT });
        if ([process.env.SPOTIFY_API_URL, process.env.GOOGLE_ACCOUNTS_URL].includes(url.origin)) return route.continue(); // tests/fake-spotify.ts, fake-google.ts
        // Spotify's player, as an empty page
        if (url.href.startsWith('https://open.spotify.com/embed/')) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><title>Player</title><p>Player</p></html>' });
        if (url.href.startsWith('https://www.google.com/maps/')) return route.fulfill({ contentType: 'text/html', body: '<title>Google Maps</title>' });
        if (url.href.startsWith('https://calendar.google.com/calendar/')) return route.fulfill({ contentType: 'text/html', body: '<title>Google Calendar</title>' });
        if (['www.aviasales.com', 'www.booking.com', 'www.airbnb.com'].includes(url.hostname)) return route.fulfill({ contentType: 'text/html', body: `<title>${url.hostname}</title>` });
        outside.push(url.href);
        return route.abort();
      }
    );
    await use(context);
    expect(outside, 'requests that left this machine').toEqual([]);
  },
  page: async ({ page, context, user, signedIn, allowed }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${m.text()} (${m.location().url})`));
    const open = new Set<Request>();
    underway.set(page, open);
    page.on('request', (r) => open.add(r));
    page.on('response', (r) => open.delete(r.request()));
    page.on('requestfailed', (r) => open.delete(r));
    if (signedIn) await signIn(context, user);
    await use(page);
    expect(errors.filter((e) => !allowed.some((a) => a.test(e))), 'errors in the browser console').toEqual([]);
  },
});

/**
 * The Users page with this user, the seed's admin and a few others. Without it, it lists a user for every test that ran
 * before, and reading the page takes longer with each (#208).
 */
export const fewUsers = (page: Page, user: User) =>
  page.route('**/api/admin/users', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const answer = await route.fetch();
    const all: { id: number; username: string }[] = await answer.json();
    const theirs = all.filter((u) => u.id === user.id || u.username === 'admin');
    await route.fulfill({ response: answer, json: [...theirs, ...all.filter((u) => !theirs.includes(u)).slice(0, 5)] });
  });

/** A row of the list by its artist and city. */
export const row = (page: Page, artist: string, city: string): Locator =>
  page.getByRole('article').filter({ has: page.locator('[data-concert-open]', { hasText: artist }), hasText: city });
/** The button in a row that opens the concert (it covers the whole row). */
export const opener = (scope: Locator) => scope.locator('[data-concert-open]');
/** A card in the Tours view by the first artist in its heading. */
export const tour = (page: Page, artist: string): Locator =>
  page.getByRole('article').filter({ has: page.getByRole('heading', { name: new RegExp(`^${artist}`) }) });
/** The concert panel. */
export const panel = (page: Page): Locator => page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Close details' }) });

export const mark = (scope: Page | Locator, status: 'Interested' | 'Going') => scope.getByRole('button', { name: new RegExp(`^${status}: `) });
/** Presses a mark and waits until the server has it. */
export async function pressMark(page: Page, button: Locator) {
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/concerts\/\d+$/.test(r.url()));
  await button.click();
  expect((await saved).ok(), 'the mark is saved').toBe(true);
}

/** Ends the session, the page stays open. Some answers renew the cookie (proxy.ts): so it is over once no request that had it is underway, and none has brought it back. */
export const endSession = (page: Page) =>
  expect(async () => {
    await page.context().clearCookies();
    expect([...underway.get(page)!].map((r) => r.url()), 'requests without an answer').toEqual([]);
    expect((await page.context().cookies()).filter((cookie) => cookie.name.includes('session-token')), 'a session brought back').toEqual([]);
  }).toPass();

/** A concert of the seed by its headliner and city. */
export async function concertId(artist: string, city: string): Promise<number> {
  const c = await prisma.concert.findFirstOrThrow({
    where: { cityMapping: { originalCity: city }, artists: { some: { isPrimary: true, artist: { name: artist } } } },
    select: { id: true },
  });
  return c.id;
}

/** Prisma's `where` for the concerts of a user's artists. The seed has others too: those of long-list.spec.ts. */
export const ofTheirArtists = (user: User) => ({ artists: { some: { artist: { userStats: { some: { userId: user.id } } } } } });

/** How far the page can be scrolled sideways: 0 on a page that fits. */
export const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** What axe calls serious or critical, in the light and in the dark colours: text nobody can read, a button without a name. */
export async function noSeriousProblems(page: Page) {
  // Colours halfway from light to dark are nobody's problem. And axe crashes on the blend mode of the map's tiles.
  await page.addStyleTag({
    content: '*, *::before, *::after { transition: none !important } .leaflet-container img.leaflet-tile { mix-blend-mode: normal !important }',
  });
  // While a page is drawn anew its title is gone for a moment: Next sends it after the rest.
  await expect(page).toHaveTitle(/./);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    // Legacy mode is axe.run() in the page itself, and `passes` with a selector for every element are of no use here:
    // three times as fast (#208). A frame is somebody else's page.
    const axe = new AxeBuilder({ page }).options({ resultTypes: ['violations', 'incomplete'], iframes: false }).setLegacyMode().exclude('.leaflet-container');
    // Only the contrast depends on the colours.
    const { violations, incomplete } = await (colorScheme === 'light' ? axe.withTags(['wcag2a', 'wcag2aa']) : axe.withRules('color-contrast')).analyze();
    // A rule that crashed has checked nothing, and axe only calls it incomplete.
    const crashed = (incomplete as ((typeof incomplete)[number] & { error?: { message: string } })[]).filter((v) => v.error);
    expect(crashed.map((v) => `${v.id}: ${v.error?.message}`), `rules axe couldn't check, ${colorScheme} colours`).toEqual([]);
    const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${colorScheme} colours`).toEqual([]);
  }
}

/**
 * Cards and panels that stay light in the dark colours, as `tag "its first words"`. axe doesn't mind
 * them: dark text on a white card can be read, and dazzles at night (#203).
 */
export async function lightInTheDark(page: Page): Promise<string[]> {
  await page.emulateMedia({ colorScheme: 'dark' });
  return page.evaluate(() => {
    const found: string[] = [];
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      if (el.closest('.leaflet-container, iframe') || !el.checkVisibility({ visibilityProperty: true })) continue;
      const { width, height } = el.getBoundingClientRect();
      if (width < 150 || height < 30) continue; // a badge, a button
      const [r, g, b, a = 1] = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
      if (a > 0.5 && (r + g + b) / 3 > 160) found.push(`${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute('aria-label') || el.id).trim().slice(0, 40)}"`);
    }
    return found;
  });
}

/** Text in a list row that runs under its mark buttons, as `artist or city: "text"`. */
export const textUnderMarks = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    for (const group of document.querySelectorAll('[role=group][aria-label^="Your plan for"]')) {
      const line = group.closest('li, article');
      if (!line) continue;
      const buttons = Array.from(group.querySelectorAll('button'), (b) => b.getBoundingClientRect());
      const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let n = texts.nextNode(); n; n = texts.nextNode()) {
        const parent = n.parentElement!;
        if (!n.nodeValue?.trim() || group.contains(n) || parent.closest('.sr-only') || !parent.checkVisibility({ visibilityProperty: true })) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of Array.from(range.getClientRects())) {
          // What `truncate` cuts off isn't seen.
          let right = r.right;
          for (let el: Element | null = parent; el && el !== line; el = el.parentElement) {
            if (getComputedStyle(el).overflowX !== 'visible') right = Math.min(right, el.getBoundingClientRect().right);
          }
          if (buttons.some((b) => r.left < b.right - 1 && right > b.left + 1 && r.top < b.bottom - 1 && r.bottom > b.top + 1)) {
            found.push(`${line.querySelector('[data-concert-open]')?.textContent}: "${n.nodeValue.trim()}"`);
          }
        }
      }
    }
    return found;
  });

/** To the Artists page by the navigation: a phone has it under "More". */
export async function goToArtists(page: Page) {
  const more = page.getByRole('button', { name: 'More', exact: true });
  const artists = page.getByRole('link', { name: 'Artists', exact: true }).filter({ visible: true });
  await expect(artists.or(more).first()).toBeVisible();
  if (!(await artists.isVisible())) await more.click();
  await artists.click();
}
