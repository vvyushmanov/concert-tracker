import type { Page } from '@playwright/test';
import type { User } from '@prisma/client';
import { hashSync } from 'bcryptjs';
import { concertId, endSession, expect, panel, prisma, test } from './fixtures';

/** The number at Friends, in the bar that this screen has. */
const requestsBadge = (page: Page) => page.getByRole('navigation').getByText(/^\d+\s*friend requests$/);

const stamps = () => ({ createdAt: Math.floor(Date.now() / 1000), updatedAt: Math.floor(Date.now() / 1000) });
let people = 0;
/** Somebody of this test's own, whose number no friendship has yet. */
async function person(): Promise<User> {
  for (;;) {
    const user = await prisma.user.create({ data: { username: `ui-friend-${process.pid}-${++people}-${Math.random().toString(36).slice(2, 7)}`, hashedPassword: hashSync('ui-test', 4), role: 'USER', ...stamps() } });
    if ((await prisma.friendship.count({ where: { id: user.id } })) === 0) return user;
  }
}
/** Its number: one no user has, if the test doesn't choose it. A test makes one of those first: the database counts on from there. */
const friendship = (a: User, b: User, { id = 1e9 + Math.floor(Math.random() * 1e9), status = 'ACCEPTED' as 'ACCEPTED' | 'PENDING' } = {}) =>
  prisma.friendship.create({ data: { id, userId: a.id, friendId: b.id, status, ...stamps() } });
const between = (a: User, b: User) =>
  prisma.friendship.findMany({ where: { OR: [{ userId: a.id, friendId: b.id }, { userId: b.id, friendId: a.id }] }, select: { status: true } }).then((rows) => rows.map((r) => r.status));

test('Unfriend removes the friend it stands beside, also when their number is that of another friendship', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 404/);
  const [ann, ben, cem] = [await person(), await person(), await person()];
  await friendship(user, ann);
  await friendship(user, cem);
  await friendship(ben, user, { id: ann.id }); // Ben's friendship has Ann's number
  await page.goto('/friends');
  const beside = (who: User) => page.getByRole('heading', { name: who.username }).locator('xpath=../..');
  await beside(ann).getByRole('button', { name: 'Unfriend' }).click();
  await beside(ann).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Friend removed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Friends (2)' })).toBeVisible();
  expect([await between(user, ann), await between(user, ben), await between(user, cem)]).toEqual([[], ['ACCEPTED'], ['ACCEPTED']]);

  // The number is now the friendship of two others.
  await friendship(ann, ben, { id: cem.id });
  await beside(cem).getByRole('button', { name: 'Unfriend' }).click();
  await beside(cem).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('button', { name: 'Friends (1)' })).toBeVisible();
  expect([await between(user, cem), await between(ann, ben)]).toEqual([[], ['ACCEPTED']]);

  // Ben was faster: what the user wanted is done.
  await page.reload(); // the message of before is gone
  await expect(page.getByRole('button', { name: 'Friends (1)' })).toBeVisible();
  await prisma.friendship.deleteMany({ where: { userId: ben.id, friendId: user.id } });
  await beside(ben).getByRole('button', { name: 'Unfriend' }).click();
  await beside(ben).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Friend removed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Friends (0)' })).toBeVisible();
});

for (const [answer, sorry] of [['Accept', 'Failed to accept request'], ['Decline', 'Failed to decline request']] as const) {
  test(`${answer}: a request that was taken back goes, one answered twice at once is answered once`, async ({ page, user, allowErrors }) => {
    allowErrors(/status of 404/);
    const gone = await friendship(await person(), user, { status: 'PENDING' });
    await page.goto('/friends');
    await expect(requestsBadge(page).filter({ visible: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Incoming (1)' }).click();
    await prisma.friendship.delete({ where: { id: gone.id } });
    await page.getByRole('button', { name: answer, exact: true }).click();
    await expect(page.getByText(sorry)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Incoming (0)' })).toBeVisible();
    await expect(requestsBadge(page)).toHaveCount(0);

    for (let i = 0; i < 5; i++) {
      const ann = await person();
      const { id } = await friendship(ann, user, { status: 'PENDING' });
      const say = () => page.request.patch(`/api/friends/${id}`, { data: { action: answer.toLowerCase() } }).then((r) => r.status());
      const said = await Promise.all([say(), say(), say(), say()]);
      expect(said.filter((status) => status === 200), said.join()).toHaveLength(1);
      expect(Math.max(...said), said.join()).toBeLessThan(500);
      expect(await between(user, ann)).toEqual(answer === 'Accept' ? ['ACCEPTED'] : []);
      expect(await prisma.notification.count({ where: { userId: ann.id } })).toBe(answer === 'Accept' ? 1 : 0);
    }
  });
}

test('Cancel takes back a request that is still open, and nothing else', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 404/);
  const [ann, ben] = [await person(), await person()];
  await friendship(user, ann);
  await friendship(user, ben, { id: ann.id, status: 'PENDING' }); // the request to Ben has Ann's number
  await page.goto('/friends');
  await page.getByRole('button', { name: 'Sent (1)' }).click();
  await prisma.friendship.deleteMany({ where: { id: ann.id } }); // Ben declines
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Failed to cancel request')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sent (0)' })).toBeVisible();
  expect(await between(user, ann)).toEqual(['ACCEPTED']);

  // Accepted in the meantime: friends, and Cancel is no Unfriend.
  const again = await friendship(user, ben, { status: 'PENDING' });
  await page.reload();
  await page.getByRole('button', { name: 'Sent (1)' }).click();
  await prisma.friendship.updateMany({ where: { id: again.id }, data: { status: 'ACCEPTED' } });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Friends (2)' })).toBeVisible();
  expect(await between(user, ben)).toEqual(['ACCEPTED']);

  const open = await friendship(user, await person(), { status: 'PENDING' });
  await page.reload();
  await page.getByRole('button', { name: 'Sent (1)' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Friend request cancelled')).toBeVisible();
  expect(await prisma.friendship.count({ where: { id: open.id } })).toBe(0);
});

test('two who ask each other at the same moment are friends, and a request sent twice at once is stored once', async ({ page, user, browser, baseURL }) => {
  for (let i = 0; i < 5; i++) {
    const ann = await person();
    const theirs = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': ann.username } });
    const { csrfToken } = await (await theirs.request.get('/api/auth/csrf')).json();
    await theirs.request.post('/api/auth/callback/credentials', { form: { csrfToken, username: ann.username, password: 'ui-test' } });
    const ask = (from: typeof page.request, whom: User) => from.post('/api/friends', { data: { username: whom.username } }).then((r) => r.status());
    expect(await Promise.all([ask(page.request, ann), ask(theirs.request, user)])).toEqual([200, 200]);
    expect(await between(user, ann)).toEqual(['ACCEPTED']);
    // One was asked, then both were told that they are friends.
    const told = await prisma.notification.findMany({ where: { OR: [{ userId: user.id, fromUserId: ann.id }, { userId: ann.id, fromUserId: user.id }] }, select: { type: true } });
    expect(told.map((n) => n.type).sort()).toEqual(['FRIEND_ACCEPTED', 'FRIEND_ACCEPTED', 'FRIEND_REQUEST']);
    await theirs.close();

    const ben = await person();
    expect((await Promise.all([1, 2, 3].map(() => ask(page.request, ben)))).sort()).toEqual([200, 400, 400]);
    expect(await between(user, ben)).toEqual(['PENDING']);
    expect(await prisma.notification.count({ where: { userId: ben.id } })).toBe(1);
  }
});

test('a request about friends that makes no sense is refused, not an error of the server', async ({ page }) => {
  const asked: [string, string, string?][] = [
    ['POST', '/api/friends', 'nonsense'],
    ['POST', '/api/friends', '{"username":{"a":1}}'],
    ['DELETE', '/api/friends'],
    ['DELETE', '/api/friends?userId=abc'],
    ['PATCH', '/api/friends/1', 'nonsense'],
    ['PATCH', '/api/friends/abc', '{"action":"accept"}'],
    ['DELETE', '/api/friends/abc'],
  ];
  for (const [method, url, data] of asked) {
    const answer = await page.request.fetch(url, { method, ...(data && { data: Buffer.from(data), headers: { 'Content-Type': 'application/json' } }) });
    expect(answer.status(), `${method} ${url} ${data ?? ''}`).toBe(400);
  }
  for (const [method, url] of [['DELETE', '/api/friends?userId=99999999999'], ['DELETE', '/api/friends/99999999999'], ['PATCH', '/api/friends/99999999999']])
    expect((await page.request.fetch(url, { method, data: { action: 'accept' } })).status(), `${method} ${url}`).toBe(404);
});

test('the numbers beside a friend are those of the concerts they show', async ({ page, user }) => {
  const ann = await person();
  await friendship(user, ann);
  const now = Math.floor(Date.now() / 1000);
  const [open, own] = await prisma.concert.findMany({ where: { dateStart: { gt: now } }, take: 2 });
  await prisma.userConcert.createMany({
    data: [{ concertId: open.id, isPrivate: false }, { concertId: own.id, isPrivate: true }].map((c) => ({ ...c, userId: ann.id, status: 'GOING' as const, ...stamps() })),
  });
  await page.goto('/friends');
  const numbers = page.getByRole('heading', { name: ann.username }).locator('xpath=..');
  await expect(numbers).toContainText('1 concerts');
  await expect(numbers).toContainText('1 upcoming');
  await prisma.userSetting.create({ data: { userId: ann.id, key: 'MAP_PRIVACY_GLOBAL', value: 'true', valueType: 'bool', ...stamps() } });
  await page.reload();
  await expect(numbers).toContainText('0 concerts');
  await expect(numbers).toContainText('0 upcoming');
});

test('a friend request is announced and accepted', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const mira = await prisma.user.findUniqueOrThrow({ where: { username: 'mira' } });
  await prisma.friendship.create({ data: { userId: mira.id, friendId: user.id, status: 'PENDING', ...stamps } });
  await page.goto('/friends');
  await expect(requestsBadge(page).filter({ visible: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Incoming (1)' }).click();
  await page.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText('Friend request accepted!')).toBeVisible();
  await expect(requestsBadge(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Friends (1)' }).click();
  await expect(page.getByRole('heading', { name: 'mira' })).toBeVisible();
});

test('the bars follow a request that is declined, and one that meets its answer', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  const mira = await prisma.user.findUniqueOrThrow({ where: { username: 'mira' } });
  const asks = () => prisma.friendship.create({ data: { userId: mira.id, friendId: user.id, status: 'PENDING', createdAt: now, updatedAt: now } });
  await asks();
  await page.goto('/friends');
  await expect(requestsBadge(page).filter({ visible: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Incoming (1)' }).click();
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByText('Friend request declined')).toBeVisible();
  await expect(requestsBadge(page)).toHaveCount(0);

  // She asks, and the user asks her: friends at once, and the bell says so.
  await prisma.friendship.deleteMany({ where: { userId: mira.id, friendId: user.id } });
  await asks();
  await page.reload();
  await expect(requestsBadge(page).filter({ visible: true })).toHaveCount(1);
  await page.getByRole('textbox').fill('mira');
  await page.getByRole('button', { name: 'Send Request' }).click();
  await expect(page.getByText('Friend request auto-accepted!')).toBeVisible();
  await expect(requestsBadge(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
});

test('a friend request in the bell leads to the friends', async ({ page, user }) => {
  const mira = await prisma.user.findUniqueOrThrow({ where: { username: 'mira' } });
  await prisma.notification.create({
    data: { userId: user.id, type: 'FRIEND_REQUEST', fromUserId: mira.id, message: 'mira sent you a friend request', createdAt: Math.floor(Date.now() / 1000) },
  });
  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await page.getByRole('button', { name: /^mira sent you a friend request/ }).click();
  await expect(page).toHaveURL('/friends');
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
});

test('the bell shows the latest notifications, its page all of them', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  await prisma.notification.createMany({
    data: Array.from({ length: 30 }, (_, i) => ({ userId: user.id, type: 'CONCERT_GONE' as const, message: `Message number ${i + 1}.`, createdAt: now - 60 * (30 - i) })),
  });
  await page.goto('/friends');
  await page.getByRole('button', { name: 'Notifications, 30 unread' }).click();
  await expect(page.getByRole('button', { name: /^Message number \d+\./ })).toHaveCount(20);
  await page.getByRole('button', { name: 'View all notifications' }).click();
  await expect(page.getByRole('button', { name: 'All (30)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unread (30)' })).toBeVisible();
  await expect(page.getByText('Message number 1.', { exact: true })).toBeVisible();
  // From the page itself it leads to its top.
  await page.evaluate(() => scrollTo(0, 600));
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300);
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByRole('button', { name: 'View all notifications' }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
});

test('"Mark all as read" leaves what came after the list was loaded', async ({ page, user }) => {
  const now = Math.floor(Date.now() / 1000);
  const make = (message: string, createdAt: number) => prisma.notification.create({ data: { userId: user.id, type: 'NEW_CONCERTS', message, createdAt } });
  for (let i = 0; i < 25; i++) await make(`Older ${i}`, now - 100 + i);
  await page.goto('/');
  await page.getByRole('button', { name: 'Notifications, 25 unread' }).click();
  await expect(page.getByText('Older 24')).toBeVisible();
  const late = await make('Came later', now);
  await page.getByRole('button', { name: 'Mark all read' }).click();
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' }), 'the five that the panel has no room for are read, too').toBeVisible();
  expect((await prisma.notification.findMany({ where: { userId: user.id, read: false } })).map((n) => n.id)).toEqual([late.id]);

  await page.goto('/notifications');
  await expect(page.getByText('Came later')).toBeVisible();
  // Without a number the bell only hasn't counted yet; once it has, no number means that the server has marked it.
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  expect(await prisma.notification.count({ where: { userId: user.id, read: false } })).toBe(0);
});

test('the bell follows what is read and deleted on the page of notifications', async ({ page, user, allowErrors }) => {
  const now = Math.floor(Date.now() / 1000);
  await prisma.notification.createMany({
    data: [1, 2, 3].map((i) => ({ userId: user.id, type: 'CONCERT_GONE' as const, message: `Message number ${i}.`, createdAt: now - i })),
  });
  await page.goto('/notifications');
  const bell = (unread: number) => page.getByRole('button', { name: unread ? `Notifications, ${unread} unread` : 'Notifications', exact: true });
  const remove = page.getByRole('button', { name: 'Delete notification' });
  await expect(bell(3)).toBeVisible();
  await remove.first().click();
  await expect(remove).toHaveCount(2);
  await expect(bell(2)).toBeVisible();

  // The server is out for a moment: nothing looks read or deleted that isn't.
  allowErrors(/status of 503/);
  const alert = page.getByRole('main').getByRole('alert');
  await page.route('**/api/notifications**', (route) => (route.request().method() === 'GET' ? route.fallback() : route.fulfill({ status: 503, json: {} })));
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(alert).toHaveText("Couldn't save. Try again.");
  await expect(page.getByRole('button', { name: 'Unread (2)' })).toBeVisible();
  await page.unroute('**/api/notifications**');

  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('button', { name: 'Unread (0)' })).toBeVisible();
  await expect(bell(0)).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test('an answer that comes late does not put an old number back, nor a second delete an error', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 404/);
  const now = Math.floor(Date.now() / 1000);
  await prisma.notification.createMany({
    data: [1, 2, 3].map((i) => ({ userId: user.id, type: 'CONCERT_GONE' as const, message: `Message number ${i}.`, createdAt: now - i })),
  });
  // The bell's first question: answered now, delivered later.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  await page.route('**/api/notifications', async (route) => {
    if (route.request().method() !== 'GET' || !first) return route.continue();
    first = false;
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await page.goto('/notifications');
  const remove = page.getByRole('button', { name: 'Delete notification' });
  await expect(remove).toHaveCount(3);
  await remove.first().click();
  await expect(page.getByRole('button', { name: 'Notifications, 2 unread' })).toBeVisible();
  const late = page.waitForResponse((r) => r.url().endsWith('/api/notifications') && r.request().method() === 'GET');
  release();
  await (await late).finished();

  // Several at once, as after a double click on a slow connection.
  const { id } = await prisma.notification.findFirstOrThrow({ where: { userId: user.id } });
  const answers = await page.evaluate((url) => Promise.all(Array.from({ length: 8 }, () => fetch(url, { method: 'DELETE' }).then((r) => r.status === 404 || r.status))), `/api/notifications/${id}`);
  expect(answers.filter((status) => status !== true && status !== 200)).toEqual([]);
  await expect(page.getByRole('button', { name: 'Notifications, 2 unread' })).toBeVisible();
});

test('a notification is not shown as read once the session is over', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 401/);
  await prisma.notification.create({ data: { userId: user.id, type: 'CONCERT_GONE', message: 'Message number 1.', createdAt: Math.floor(Date.now() / 1000) } });
  await page.goto('/notifications');
  await expect(page.getByRole('button', { name: 'Unread (1)' })).toBeVisible();
  await endSession(page);
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText("Couldn't save. Try again.");
  await expect(page.getByRole('button', { name: 'Unread (1)' })).toBeVisible();
});

test('notifications that cannot be loaded are not called none', async ({ page, allowErrors }) => {
  allowErrors(/status of 503/);
  await page.route('**/api/notifications**', (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto('/notifications');
  await expect(page.getByRole('main').getByRole('alert')).toHaveText("Couldn't load the notifications. Try again later.");
  await expect(page.getByText('No notifications yet')).toHaveCount(0);
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(page.getByRole('banner').getByRole('alert')).toBeVisible();
  await expect(page.getByText('No notifications', { exact: true })).toHaveCount(0);
});

test('a notification opens its concert and is read then', async ({ page, user }) => {
  const id = await concertId('Saint Voltage', 'Lyon');
  await prisma.notification.create({
    data: { userId: user.id, type: 'CONCERT_GONE', concertId: id, message: 'No longer listed: Saint Voltage - Tour, Lyon.', createdAt: Math.floor(Date.now() / 1000) },
  });
  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await page.getByRole('button', { name: /^No longer listed: Saint Voltage/ }).click();
  await expect(page).toHaveURL(`/?concert=${id}`);
  await expect(panel(page).getByRole('note')).toContainText('No longer listed');
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
});
