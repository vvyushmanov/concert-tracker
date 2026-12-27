/** Every page on a computer and on a phone: opens without errors, fits the screen, can be read by everybody. */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { serverToday } from '../lib/concertDates';
import { createInvite } from '../lib/invites';
import { STEPS } from '../lib/setupSteps';
import { concertId, expect, fewUsers, lightInTheDark, noSeriousProblems, prisma, sideways, test, type Account } from './fixtures';
import { madeUpSearch } from './made-up-search';
import { friendOf } from './trip-shows';

type Url = (user: Account) => string | Promise<string>;
/** Nine days around a concert in Wien → the trip's id. `later`: so many days after that. */
async function savedTrip(user: Account, later = 0, shown = false): Promise<number> {
  const wien = await concertId('Ashen Meridian', 'Wien');
  const { dateStart } = await prisma.concert.findUniqueOrThrow({ where: { id: wien } });
  const [out, back] = [-3, 5].map((n) => dateStart + (n + later) * 86_400);
  const stamps = { createdAt: serverToday(), updatedAt: serverToday() };
  const { id } = await prisma.trip.create({
    data: { userId: user.id, name: 'Wien and a very long way through the whole of Mitteleuropa', notes: 'Hotel by the station', dayOut: out, dayBack: back, shown, ...stamps, concerts: { create: { concertId: wien, must: true } } },
  });
  return id;
}
/** By the page's folder in app/; a page can be here with several views of it. */
const USER: Record<string, Record<string, Url>> = {
  '/': {
    concerts: () => '/',
    tours: () => '/?view=tours',
    'past concerts': () => '/?past=1',
    'concert panel': async () => `/?concert=${await concertId('Ashen Meridian', 'Wien')}`,
    'the concerts of a notification': async (user) => {
      const ids = [await concertId('Ashen Meridian', 'Wien'), await concertId('Hollow Kin', 'Tbilisi')];
      const { id } = await prisma.notification.create({
        data: { userId: user.id, type: 'NEW_CONCERTS', message: '2 new concerts: Ashen Meridian and Hollow Kin.', concertIds: JSON.stringify(ids), createdAt: Math.floor(Date.now() / 1000) },
      });
      return `/?news=${id}`;
    },
  },
  '/concerts/[id]': { 'concert page': async () => `/concerts/${await concertId('Ashen Meridian', 'Wien')}` },
  '/artists': {
    artists: () => '/artists',
    'favorite artists': async (user) => {
      await prisma.userArtist.updateMany({ where: { userId: user.id, artist: { name: { in: ['Ashen Meridian', 'Vow of Salt'] } } }, data: { favorite: true } });
      return '/artists?show=favorites';
    },
  },
  '/artists/spotify': { 'artists from Spotify': () => '/artists/spotify' },
  '/artists/[id]': { artist: async () => `/artists/${(await prisma.artist.findUniqueOrThrow({ where: { name: 'Glass Cathedral' } })).id}` },
  '/calendar': { calendar: () => '/calendar' },
  '/map': { map: () => '/map' },
  '/countries': { countries: () => '/countries' },
  '/countries/[country]': { country: () => '/countries/Germany' },
  '/friends': {
    friends: async (user) => {
      await savedTrip(await friendOf(user), 0, true);
      return '/friends';
    },
  },
  '/trips': {
    'trips, saved, past and a friend\'s': async (user) => {
      await savedTrip(user);
      await savedTrip(user, -400);
      await savedTrip(await friendOf(user), 0, true);
      return '/trips';
    },
    'trips before the first one': () => '/trips',
  },
  '/trips/[id]': { 'a saved trip': async (user) => `/trips/${await savedTrip(user)}` },
  '/trips/shared/[id]': { 'a friend\'s trip': async (user) => `/trips/shared/${await savedTrip(await friendOf(user), 0, true)}` },
  '/trips/plan': {
    'a trip': async () => `/trips/plan?must=${await concertId('Ashen Meridian', 'Wien')}`,
    'a trip that can\'t be': () => '/trips/plan',
  },
  '/welcome': Object.fromEntries(STEPS.map((step) => [`setup: ${step}`, async (user: Account) => {
    await prisma.userSetting.create({ data: { userId: user.id, key: 'SETUP', value: step, valueType: 'string', createdAt: 0, updatedAt: 0 } });
    return '/welcome';
  }])),
  '/notifications': {
    notifications: async (user) => {
      const types = ['NEW_CONCERTS', 'CONCERT_GONE', 'CONCERT_BACK', 'SPOTIFY', 'CALENDAR', 'BACKUP'] as const;
      const message = '14 new concerts. Favorites: Vow of Salt (11). Also: Pale Harbour, Saint Voltage and Hollow Kin.';
      await prisma.notification.createMany({ data: types.map((type) => ({ userId: user.id, type, message, createdAt: Math.floor(Date.now() / 1000) })) });
      return '/notifications';
    },
  },
  '/settings': {
    settings: () => '/settings',
    'notification settings': async (user) => {
      const rules = { bell: true, others: 'some', countries: ['de'], km: 1000 };
      const stamps = { createdAt: 0, updatedAt: 0 };
      await prisma.userSetting.create({ data: { userId: user.id, key: 'NEWS_RULES', value: JSON.stringify(rules), valueType: 'json', ...stamps } });
      return '/settings?tab=notifications';
    },
    'account settings': () => '/settings?tab=account',
    'Spotify settings': () => '/settings?tab=spotify',
    'calendar settings': () => '/settings?tab=calendar',
    'country settings': () => '/settings?tab=countries',
    'privacy settings': () => '/settings?tab=privacy',
    'backup settings': () => '/settings?tab=backup',
  },
};
const ADMIN: Record<string, Record<string, Url>> = {
  '/admin/users': { users: () => '/admin/users' },
  '/admin/settings': { 'global settings': () => '/admin/settings' },
  '/admin/audit': {
    'audit log': async (user) => {
      const change = { userId: user.id, key: 'SETLISTFM_API_KEY', createdAt: Math.floor(Date.now() / 1000) };
      await prisma.settingAuditLog.createMany({ data: [{ ...change, oldValue: null, newValue: '40' }, { ...change, oldValue: '40', newValue: '' }] });
      return '/admin/audit';
    },
  },
  '/admin/ingest': {
    deliveries: async () => {
      const createdAt = Math.floor(Date.now() / 1000) - 3600;
      const page = { received: 25, listings: 25, payload: '', createdAt, finishedAt: createdAt + 60 };
      const failed = { status: 'ERROR' as const, error: `the page wasn't stored: ${'x'.repeat(200)}` };
      await prisma.ingestBatch.createMany({
        skipDuplicates: true,
        data: [{ ...page, batchId: 'pages-spec-fr-p1', status: 'DONE' }, { ...page, ...failed, batchId: 'pages-spec-fr-p2' }],
      });
      // deliveries.spec.ts may have put it back in the queue
      await prisma.ingestBatch.update({ where: { batchId: 'pages-spec-fr-p2' }, data: failed });
      const run = { job: 'coords', startedBy: 'schedule', startedAt: createdAt, finishedAt: createdAt + 60, summary: '0 of 12 cities got coordinates' };
      await prisma.jobRun.deleteMany({ where: { job: 'coords' } });
      await prisma.jobRun.create({ data: { ...run, outcome: 'FAILED', error: `OperationalError: ${'x'.repeat(200)}` } });
      return '/admin/ingest';
    },
  },
  '/admin/search': {
    'concert search': async (user) => {
      await madeUpSearch(`Band of ${user.username} ${'x'.repeat(60)}`);
      return '/admin/search';
    },
  },
};
const SIGNED_OUT: Record<string, Record<string, Url>> = {
  '/login': { login: () => '/login', 'login after an unknown account': () => '/login?problem=unknown&with=google' },
  '/invite/[token]': {
    invitation: async (user) => `/invite/${(await createInvite(user.id, Math.floor(Date.now() / 1000))).token}`,
    'invitation that is over': () => '/invite/made-up',
  },
};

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
  await noSeriousProblems(page);
  expect(await lightInTheDark(page), 'light in the dark colours').toEqual([]);
}
const checks = (pages: Record<string, Record<string, Url>>) => {
  for (const views of Object.values(pages)) for (const [name, url] of Object.entries(views)) test(name, async ({ page, user }) => check(page, await url(user)));
};

test.describe('pages', () => checks(USER));
test.describe('admin pages', () => {
  test.use({ role: 'ADMIN' });
  test.beforeEach(({ page, user }) => fewUsers(page, user));
  checks(ADMIN);
});
test.describe('signed out', () => {
  test.use({ signedIn: false });
  checks(SIGNED_OUT);
});
