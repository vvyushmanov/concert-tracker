/** A trip that friends see and join (#221). Who sees what: tests/trips-for-friends.test.ts. */
import type { Page } from '@playwright/test';
import { expect, noSeriousProblems, prisma, sideways, signIn, test, type Account } from './fixtures';
import { friendOf, on, savedWith, shows, span } from './trip-shows';

const card = (page: Page) => page.getByRole('region', { name: 'Friends', exact: true });
const toggle = (page: Page) => page.getByRole('checkbox', { name: 'Show this trip to my friends' });
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);
};
const saved = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/trips\/\d+$/.test(r.url()) && r.ok());
async function become(page: Page, user: Account) {
  await page.goto('about:blank');
  await signIn(page.context(), user);
}

test('one shows a trip, the other joins it, and both see who is in', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Berlin', day: 7 } });
  const friend = await friendOf(user);
  const id = await savedWith(user, [Alder.id, Birch.id, Cedar.id], { name: 'Secretname', notes: 'secretnotes' });
  await prisma.userConcert.create({ data: { userId: user.id, concertId: Cedar.id, status: 'INTERESTED', isPrivate: true, notes: 'secretmark', createdAt: 0, updatedAt: 0 } });

  await page.goto(`/trips/${id}`);
  await expect(toggle(page)).not.toBeChecked();
  await expect(card(page)).not.toContainText('private');
  const done = saved(page);
  await toggle(page).check();
  await done;
  await expect(card(page)).toContainText(`You keep ${Cedar.name} private: friends don’t see it here.`);
  await fine(page);
  await page.reload();
  await expect(toggle(page)).toBeChecked();

  await become(page, friend);
  await page.goto('/trips');
  const theirs = page.getByRole('list', { name: 'Friends’ trips' }).getByRole('listitem');
  await expect(theirs).toHaveCount(1);
  await expect(theirs).toContainText(user.username);
  await expect(theirs).toContainText('2 concerts');
  await expect(theirs).not.toContainText('€');
  await theirs.getByRole('link', { name: 'Wien and Praha' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Wien and Praha' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Concerts' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'Map of the route: Wien, Praha' })).toBeVisible();
  await fine(page);

  // Not what the page shows: all that the server sends
  for (const url of ['/trips', `/trips/shared/${id}`, '/api/friends']) {
    const sent = await (await page.request.get(url)).text();
    expect(sent, url).toContain(user.username);
    for (const secret of ['Secretname', 'secretnotes', 'secretmark', Cedar.name]) expect(sent, url).not.toContain(secret);
  }

  await page.getByRole('button', { name: 'Join this trip' }).click();
  await expect(page.getByText('You are in, and this trip is yours. 2 concerts marked Interested')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Wien and Praha' })).toBeVisible();
  await expect(page).toHaveURL(/\/trips\/\d+$/);
  await expect(toggle(page)).not.toBeChecked(); // theirs, and shown to nobody
  const own = page.url();
  await expect(page.getByText(`With ${user.username}`)).toBeVisible();
  await page.getByRole('link', { name: user.username, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'You are in' })).toBeVisible();
  await page.getByRole('link', { name: 'Your own trip' }).click();
  await expect(page).toHaveURL(own);
  await page.goto('/trips');
  await expect(theirs).toContainText('You are in');

  await become(page, user);
  await page.goto('/notifications');
  await page.getByText(`${friend.username} joined your trip “Secretname”`).click();
  await expect(page).toHaveURL(`/trips/${id}`);
  await expect(page.getByText(`With ${friend.username}`)).toBeVisible();
  await expect(card(page)).toContainText('Whoever joined keeps a trip of their own.');
});

test('a friend’s trips on the Friends page; one that isn’t shown any more is gone, also for Join', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 404/);
  const friend = await friendOf(user);
  const { Alder } = await shows(friend, { Alder: { city: 'Wien', day: 4 } });
  const id = await savedWith(friend, [Alder.id], { shown: true });
  await page.goto('/friends');
  const trips = page.getByRole('list', { name: `Trips of ${friend.username}` });
  await trips.getByRole('link', { name: `Wien in ${new Date((await prisma.concert.findUniqueOrThrow({ where: { id: Alder.id } })).dateStart * 1000).toLocaleString('en', { month: 'long', timeZone: 'UTC' })}, ${span(0, 8)}` }).click();
  await expect(page).toHaveURL(`/trips/shared/${id}`);
  const join = page.getByRole('button', { name: 'Join this trip' });
  await expect(page.getByText(`${friend.username} gets a message.`)).toBeVisible();
  await prisma.trip.update({ where: { id }, data: { shown: false } });
  await join.click();
  await expect(page.getByRole('heading', { name: 'No such trip' })).toBeVisible();
  expect(await prisma.trip.count({ where: { userId: user.id } })).toBe(0);
  await page.goto('/friends');
  await expect(page.getByRole('heading', { name: friend.username })).toBeVisible();
  await expect(trips).toHaveCount(0);
});

test('Join without an answer can be pressed again', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500/);
  const friend = await friendOf(user);
  const { Alder } = await shows(friend, { Alder: { city: 'Wien', day: 4 } });
  const id = await savedWith(friend, [Alder.id], { shown: true });
  // It arrives, but the user never hears of it
  await page.route('**/api/trips/*/join', async (route) => {
    await route.fetch();
    await route.fulfill({ status: 500, json: {} });
  }, { times: 1 });
  await page.goto(`/trips/shared/${id}`);
  const join = page.getByRole('button', { name: 'Join this trip' });
  await join.click();
  await expect(page.getByText('That didn’t work. Try again in a moment.')).toBeVisible();
  await join.click();
  await expect(page.getByText('You are in, and this trip is yours')).toBeVisible();
  expect([await prisma.trip.count({ where: { userId: user.id } }), await prisma.notification.count({ where: { userId: friend.id, type: 'TRIP' } })]).toEqual([1, 1]);
});

test('who hides all concerts from friends: the trip isn’t shown, joining is quiet, and the pages say so', async ({ page, user }) => {
  await prisma.userSetting.create({ data: { userId: user.id, key: 'MAP_PRIVACY_GLOBAL', value: 'true', valueType: 'bool', createdAt: 0, updatedAt: 0 } });
  const friend = await friendOf(user);
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 } });
  const mine = await savedWith(user, [Alder.id], { shown: true });
  await page.goto(`/trips/${mine}`);
  await expect(card(page)).toContainText('You hide all your concerts from friends, so they don’t see this trip either.');
  await card(page).getByRole('link', { name: 'Privacy settings' }).click();
  await expect(page.getByText('visible to your friends on the concert map, and none of your trips')).toBeVisible();

  const id = await savedWith(friend, [Birch.id], { shown: true });
  await page.goto(`/trips/shared/${id}`);
  await expect(page.getByText(`You hide your concerts from friends, so ${friend.username} isn’t told.`)).toBeVisible();
  await page.getByRole('button', { name: 'Join this trip' }).click();
  await expect(page.getByText('You are in, and this trip is yours')).toBeVisible();
  expect(await prisma.notification.count({ where: { userId: friend.id } })).toBe(0);
});

test('the switch: what friends don’t see and why, and one that isn’t saved goes back', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500/);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await savedWith(user, [Alder.id]);
  await page.goto(`/trips/${id}`);
  await page.route('**/api/trips/*', (route) => route.fulfill({ status: 500, json: {} }), { times: 1 });
  await toggle(page).click();
  await expect(card(page).getByRole('alert')).toHaveText('That is not saved. Try again in a moment.');
  await expect(toggle(page)).not.toBeChecked();

  const done = saved(page);
  await toggle(page).check();
  await done;
  await expect(card(page)).toContainText('You have no friends here yet.');
  await friendOf(user);
  await prisma.userConcert.create({ data: { userId: user.id, concertId: Alder.id, status: 'GOING', isPrivate: true, createdAt: 0, updatedAt: 0 } });
  await page.reload();
  await expect(card(page)).toContainText('You keep all its concerts private, so friends don’t see the trip.');
});

test('a friend’s trip says who else is in, and what the user and the source say about its concerts', async ({ page, user }) => {
  const [friend, other] = [await friendOf(user), await friendOf(user)];
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Praha', day: 6 }, Cedar: { city: 'Berlin', day: 7 } });
  const id = await savedWith(friend, [Alder.id, Birch.id, Cedar.id], { shown: true });
  const copy = await savedWith(other, [Alder.id]);
  await prisma.trip.updateMany({ where: { id: { in: [id, copy] } }, data: { groupId: id } });
  await prisma.userConcert.createMany({ data: ([[Alder, 'GOING'], [Birch, 'INTERESTED']] as const).map(([c, status]) => ({ userId: user.id, concertId: c.id, status, createdAt: 0, updatedAt: 0 })) });
  await prisma.concert.update({ where: { id: Cedar.id }, data: { delistedAt: 1 } });
  await page.goto(`/trips/shared/${id}`);
  await expect(page.getByText(`Also in: ${other.username}`)).toBeVisible();
  const concerts = page.getByRole('list', { name: 'Concerts' }).getByRole('listitem');
  await expect(concerts).toHaveText([/Alder.*You are going$/, /Birch.*You are interested$/, /Cedar.*No longer listed at the source, it may be cancelled$/]);
  await fine(page);
});

test('a concert whose place nobody knows yet: friends see it, and the owner isn’t told otherwise', async ({ page, user }) => {
  await friendOf(user);
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Graz', day: 6 } });
  const id = await savedWith(user, [Alder.id, Birch.id], { shown: true });
  await prisma.userConcert.create({ data: { userId: user.id, concertId: Alder.id, status: 'GOING', isPrivate: true, createdAt: 0, updatedAt: 0 } });
  await page.goto(`/trips/${id}`);
  await expect(card(page)).toContainText(`You keep ${Alder.name} private: friends don’t see it here.`);
});

test('without a home city: a trip can be joined and looked at, no longer shown, and deleted', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500/);
  await prisma.userSetting.deleteMany({ where: { userId: user.id, key: 'HOME_CITY' } });
  const friend = await friendOf(user);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  await page.goto(`/trips/shared/${await savedWith(friend, [Alder.id], { shown: true })}`);
  await page.getByRole('button', { name: 'Join this trip' }).click();
  await expect(page.getByText('You are in, and this trip is yours')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Set your home city' })).toBeVisible();
  await expect(page.getByText(`With ${friend.username}`)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Concerts' }).getByRole('link', { name: Alder.name })).toBeVisible();
  await fine(page);

  const shown = async () => (await prisma.trip.findFirstOrThrow({ where: { userId: user.id } })).shown;
  for (const next of [true, false]) {
    const done = saved(page);
    await toggle(page).setChecked(next);
    await done;
    expect(await shown()).toBe(next);
  }
  const url = page.url();
  await page.route('**/api/trips/*', (route) => route.fulfill({ status: 500, json: {} }), { times: 1 });
  await page.getByRole('button', { name: 'Delete trip' }).click();
  await expect(page.getByText('The trip is not deleted. Try again in a moment.')).toBeVisible();
  await expect(page).toHaveURL(url);
  await page.getByRole('button', { name: 'Delete trip' }).click();
  await expect(page).toHaveURL(/\/trips$/);
  await expect(page.getByText(/^“Wien in .*” deleted$/)).toBeVisible();

  const over = await savedWith(user, [Alder.id]);
  await prisma.trip.update({ where: { id: over }, data: { dayOut: on(-400), dayBack: on(-392) } });
  await page.goto(`/trips/${over}`);
  await expect(page.getByRole('button', { name: 'Delete trip' })).toBeVisible();
  await expect(toggle(page)).toHaveCount(0);
});

test('the switch when the answer gets lost: sent again, and never “not saved” for what friends see', async ({ page, user, allowErrors }) => {
  allowErrors(/ERR_FAILED/);
  await friendOf(user);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await savedWith(user, [Alder.id]);
  const lose = (times: number) => page.route('**/api/trips/*', async (route) => {
    await route.fetch(); // it arrives
    await route.abort();
  }, { times });
  await page.goto(`/trips/${id}`);
  await lose(1);
  const done = saved(page);
  await toggle(page).click();
  await done;
  await expect(toggle(page)).toBeChecked();
  await expect(card(page).getByRole('alert')).toHaveCount(0);

  await lose(2);
  await toggle(page).click();
  await expect(card(page).getByRole('alert')).toHaveText('No answer came, so this may not be saved. Press it again.');
  // Back in the tab, the page has what the server has
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(card(page).getByRole('alert')).toHaveCount(0);
  await expect(toggle(page)).not.toBeChecked();
});

test('the page loaded again after a press: a later one that failed is still said, and one that arrived is there', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500|ERR_FAILED/);
  await friendOf(user);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await savedWith(user, [Alder.id]);
  await page.goto(`/trips/${id}`);
  const name = (text: string) => expect(page.getByRole('heading', { level: 1 })).toHaveText(text);
  const again = (url: URL) => url.pathname === `/trips/${id}` && url.searchParams.has('_rsc');

  // As it was after the first press, but it comes after the second one
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(again, async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }); // without `times`: with the last rule gone, Playwright lets go of what is held
  await prisma.trip.update({ where: { id }, data: { name: 'Loaded once' } });
  const first = page.waitForRequest((r) => again(new URL(r.url())));
  await toggle(page).click();
  await first;
  await page.route('**/api/trips/*', (route) => route.fulfill({ status: 500, json: {} }), { times: 1 });
  await toggle(page).click();
  const alert = card(page).getByRole('alert');
  await expect(alert).toHaveText('That is not saved. Try again in a moment.');
  release();
  await name('Loaded once');
  await expect(alert).toBeVisible();
  await expect(toggle(page)).toBeChecked();

  // Off, and nobody heard that it arrived. The page then says what the server has
  await page.route('**/api/trips/*', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 2 });
  await toggle(page).click();
  await expect(alert).toHaveText(/^No answer came/);
  await expect(toggle(page)).toBeChecked();
  await prisma.trip.update({ where: { id }, data: { name: 'Loaded twice' } });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await name('Loaded twice');
  await expect(toggle(page)).not.toBeChecked();
  await expect(alert).toHaveCount(0);
});

test('the page loaded again has what was pressed: nothing is left to say, whatever became of the answers', async ({ page, user, allowErrors }) => {
  allowErrors(/status of 500|ERR_FAILED/);
  await friendOf(user);
  const { Alder } = await shows(user, { Alder: { city: 'Wien', day: 4 } });
  const id = await savedWith(user, [Alder.id]);
  const alert = card(page).getByRole('alert');
  const again = (url: URL) => url.pathname === `/trips/${id}` && url.searchParams.has('_rsc');
  /** Switched on, which is saved; the page is loaded again only when told to. */
  const on = async (): Promise<() => void> => {
    await prisma.trip.update({ where: { id }, data: { shown: false, name: 'Spring' } });
    await page.goto(`/trips/${id}`);
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route(again, async (route) => {
      await held;
      await route.continue();
    });
    const reload = page.waitForRequest((r) => again(new URL(r.url())));
    await toggle(page).click();
    await reload;
    await prisma.trip.update({ where: { id }, data: { name: 'Loaded again' } });
    return release;
  };
  const loadedAgain = () => expect(page.getByRole('heading', { level: 1 })).toHaveText('Loaded again');

  // Off arrives, its answers don't: the page says what it said when it was opened, and the switch follows
  let release = await on();
  await page.route('**/api/trips/*', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 2 });
  await toggle(page).click();
  await expect(alert).toHaveText(/^No answer came/);
  await expect(toggle(page)).toBeChecked();
  release();
  await loadedAgain();
  await expect(toggle(page)).not.toBeChecked();
  await expect(alert).toHaveCount(0);

  // Off and on again, and neither is saved: it is on as before, which is what was pressed last
  await page.unroute(again);
  release = await on();
  let answer = () => {};
  const both = new Promise<void>((done) => (answer = done));
  await page.route('**/api/trips/*', async (route) => {
    await both;
    await route.fulfill({ status: 500, json: {} });
  }, { times: 2 });
  await toggle(page).click();
  await toggle(page).click();
  answer();
  await expect(alert).toHaveText('That is not saved. Try again in a moment.');
  release();
  await loadedAgain();
  await expect(alert).toHaveCount(0);
  await expect(toggle(page)).toBeChecked();
});
