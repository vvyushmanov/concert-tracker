/** Every page on a computer and on a phone: opens without errors, fits the screen, can be read by everybody. */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { concertId, expect, prisma, sideways, test, type Account } from './fixtures';

type Url = (user: Account) => string | Promise<string>;
/** By the page's folder in app/; a page can be here with several views of it. */
const USER: Record<string, Record<string, Url>> = {
  '/': {
    concerts: () => '/',
    tours: () => '/?view=tours',
    'past concerts': () => '/?past=1',
    'concert panel': async () => `/?concert=${await concertId('Ashen Meridian', 'Wien')}`,
  },
  '/concerts/[id]': { 'concert page': async () => `/concerts/${await concertId('Ashen Meridian', 'Wien')}` },
  '/artists': { artists: () => '/artists' },
  '/artists/[id]': { artist: async () => `/artists/${(await prisma.artist.findUniqueOrThrow({ where: { name: 'Glass Cathedral' } })).id}` },
  '/calendar': { calendar: () => '/calendar' },
  '/map': { map: () => '/map' },
  '/countries': { countries: () => '/countries' },
  '/countries/[country]': { country: () => '/countries/Germany' },
  '/friends': { friends: () => '/friends' },
  '/notifications': { notifications: () => '/notifications' },
  '/settings': { settings: () => '/settings' },
};
const ADMIN: Record<string, Record<string, Url>> = {
  '/admin/users': { users: () => '/admin/users' },
  '/admin/settings': { 'global settings': () => '/admin/settings' },
  '/admin/audit': {
    'audit log': async (user) => {
      const change = { userId: user.id, key: 'MIN_PLAYCOUNT', createdAt: Math.floor(Date.now() / 1000) };
      await prisma.settingAuditLog.createMany({ data: [{ ...change, oldValue: null, newValue: '40' }, { ...change, oldValue: '40', newValue: '' }] });
      return '/admin/audit';
    },
  },
  '/scanner': { scanner: () => '/scanner' },
};
const SIGNED_OUT: Record<string, Record<string, Url>> = { '/login': { login: () => '/login' } };

test('every page of the app is in this file', () => {
  const app = path.join(__dirname, '../app');
  const pages = readdirSync(app, { recursive: true, encoding: 'utf8' })
    .filter((f) => path.basename(f) === 'page.tsx')
    .map((f) => `/${path.dirname(f).replace(/^\.$/, '')}`);
  expect(Object.keys({ ...USER, ...ADMIN, ...SIGNED_OUT }).sort(), 'a new page? Add it here').toEqual(pages.sort());
});

async function check(page: Page, url: string) {
  const response = await page.goto(url);
  expect(response?.status()).toBe(200);
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  // What the page loads after its first paint.
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/^Loading/).filter({ visible: true })).toHaveCount(0);
  expect(await sideways(page), 'px to scroll sideways').toBe(0);
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).exclude('.leaflet-container').analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}
const checks = (pages: Record<string, Record<string, Url>>) => {
  for (const views of Object.values(pages)) for (const [name, url] of Object.entries(views)) test(name, async ({ page, user }) => check(page, await url(user)));
};

test.describe('pages', () => checks(USER));
test.describe('admin pages', () => {
  test.use({ role: 'ADMIN' });
  checks(ADMIN);
});
test.describe('signed out', () => {
  test.use({ signedIn: false });
  checks(SIGNED_OUT);
});
