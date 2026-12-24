/** What an API route is sent and can't use: it says so (400, or 404), and that is no error of the server. */
import type { Page } from '@playwright/test';
import { expect, prisma, test } from './fixtures';

type Asked = [method: string, url: string, body?: string];
/** Those the server took for its own error. */
async function failures(page: Page, asked: Asked[]) {
  const failed: string[] = [];
  for (const [method, url, body] of asked) {
    const answer = await page.request.fetch(url, { method, maxRedirects: 0, ...(body && { data: Buffer.from(body), headers: { 'Content-Type': 'application/json' } }) });
    if (answer.status() >= 500) failed.push(`${answer.status()} ${method} ${url} ${body ?? ''}`);
  }
  return failed;
}
test.skip(({ isMobile }) => isMobile, 'no page: the same on every screen');

test("a user's routes refuse a wrong input", async ({ page, user }) => {
  expect(await failures(page, [
    ['DELETE', '/api/notifications/abc'],
    ['DELETE', '/api/notifications/99999999999'],
    ['PATCH', '/api/notifications', 'nonsense'],
    ['PATCH', '/api/notifications', '{"notificationIds":["1"]}'],
    ['PATCH', '/api/notifications', '{"notificationIds":[99999999999]}'],
    ['PATCH', '/api/notifications', '{"markAllRead":true,"upTo":99999999999}'],
    ['PATCH', '/api/settings/user', '{}'],
    ['PATCH', '/api/settings/user', '[null]'],
    ['PATCH', '/api/settings/user', 'nonsense'],
    ['PATCH', '/api/settings/user-countries', 'nonsense'],
    ['PATCH', '/api/settings/user-countries', '{"countryId":"abc","userActive":true}'],
    ['PATCH', '/api/settings/user-countries', '{"countryId":999999,"userActive":true}'],
    ['PATCH', '/api/settings/user-countries', '{"countryId":99999999999,"userActive":false}'],
    ['POST', '/api/settings/user-countries', 'nonsense'],
    ['PUT', '/api/settings/trips', 'nonsense'],
    ['PATCH', '/api/settings/news', 'nonsense'],
    ['GET', '/api/map/concerts?startDate=abc'],
    ['GET', '/api/map/concerts?endDate=99999999999999'],
    ['GET', '/api/map/concerts?friendIds=99999999999&artistIds=x&countryIds=-1'],
    ['GET', '/api/concerts/99999999999'],
    ['GET', '/api/concerts/past?before=abc'],
    ['PATCH', '/api/concerts/99999999999', '{"status":"GOING"}'],
    ['PATCH', '/api/concerts/1', 'nonsense'],
    ['POST', '/api/user-artists', '{"artistId":"abc"}'],
    ['POST', '/api/user-artists', '{"artistId":99999999999}'],
    ['POST', '/api/user-artists', '{"name":5}'],
    ['DELETE', '/api/user-artists?artistId=99999999999'],
    ['GET', '/api/artists/search?q=%25%25'],
    ['PATCH', '/api/hints', 'nonsense'],
    ['POST', '/api/trips', 'nonsense'],
    ['PATCH', '/api/trips/99999999999', '{"name":"x"}'],
  ])).toEqual([]);

  // One of each, to the letter
  expect((await page.request.get('/api/map/concerts?startDate=abc')).status()).toBe(400);
  expect((await page.request.delete('/api/notifications/abc')).status()).toBe(400);
  expect((await page.request.patch('/api/settings/user-countries', { data: { countryId: 999999, userActive: true } })).status()).toBe(404);
  // And a right one still gets through
  const { id } = await prisma.country.findFirstOrThrow({ where: { code: 'fr' } });
  for (const [countryId, userActive] of [[id, false], [String(id), true]]) {
    expect((await page.request.patch('/api/settings/user-countries', { data: { countryId, userActive } })).status()).toBe(200);
    expect(await prisma.userActiveCountry.count({ where: { userId: user.id, countryId: id } })).toBe(userActive ? 1 : 0);
  }
});

test.describe('an admin', () => {
  test.use({ role: 'ADMIN' });

  test("an admin's routes refuse a wrong input", async ({ page, user }) => {
    expect(await failures(page, [
      ['GET', '/api/settings/audit?limit=abc'],
      ['GET', '/api/settings/audit?limit=-1'],
      ['GET', '/api/settings/audit?offset=99999999999'],
      ['PATCH', '/api/settings/global', 'nonsense'],
      ['PATCH', '/api/settings/global', '{}'],
      ['POST', '/api/settings/countries', 'nonsense'],
      ['DELETE', '/api/settings/countries', 'nonsense'],
      ['DELETE', '/api/settings/countries', '{"id":99999999999}'],
      ['DELETE', '/api/settings/user-countries', '{"id":"abc"}'],
      ['GET', '/api/admin/users/99999999999'],
      ['PATCH', '/api/admin/users/99999999999', '{}'],
      ['DELETE', '/api/admin/users/99999999999'],
      ['POST', '/api/admin/users', 'nonsense'],
      ['POST', '/api/admin/users', '{"username":["a"],"password":5}'],
    ])).toEqual([]);
    expect((await page.request.get('/api/settings/audit?limit=abc')).status()).toBe(400);
    expect((await page.request.get('/api/settings/audit?limit=2&offset=1')).status()).toBe(200);
    // Nothing is changed, so nothing is said to be
    for (const data of [Buffer.from('nonsense'), {}, { password: 123456 }, { role: 'KING' }]) {
      expect((await page.request.patch(`/api/admin/users/${user.id}`, { data, headers: { 'Content-Type': 'application/json' } })).status()).toBe(400);
    }
    expect(await prisma.settingAuditLog.count({ where: { userId: user.id } })).toBe(0);
  });
});
