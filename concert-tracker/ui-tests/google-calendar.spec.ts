/**
 * The calendar "Concerts" in Google Calendar (#237): switched on in the settings, filled by the
 * marks, switched off. Google, with the page where people agree, is tests/fake-google.ts; an
 * account there is named after the test's user, so each test has a calendar of its own.
 */
import type { Page } from '@playwright/test';
import { connectCalendar } from './connected';
import { concertId, expect, lightInTheDark, mark, noSeriousProblems, panel, pressMark, prisma, sideways, test, type Account } from './fixtures';

const TAB = '/settings?tab=calendar';
const google = process.env.GOOGLE_ACCOUNTS_URL!;
interface There {
  summary: string;
  events: { summary: string; description: string; start: { date?: string } }[];
}
/** What is in this account's calendars at Google. */
const there = async (page: Page, account: string): Promise<There[]> => (await page.request.get(`${google}/test?account=${account}`)).json();
const trouble = (page: Page, account: string, what: 'off' | 'down' | 'ended' | 'deleted' | '') => page.request.post(`${google}/test?account=${account}&trouble=${what}`);
const titles = async (page: Page, account: string) => (await there(page, account)).flatMap((c) => c.events.map((e) => e.summary)).sort();

async function agree(page: Page, account: string) {
  await expect(page.getByRole('heading', { name: 'Choose an account' })).toBeVisible();
  await page.getByLabel('Account').fill(account);
  await page.getByRole('button', { name: 'Continue' }).click();
}
async function switchOn(page: Page, user: Account) {
  await page.goto(TAB);
  await page.getByRole('link', { name: 'Switch it on' }).click();
  await agree(page, user.username);
  await expect(page.getByRole('status').filter({ hasText: '“Concerts” is in your Google Calendar now.' })).toBeVisible();
}
/** With marks of the test's own only. */
async function going(user: Account, ...ids: number[]) {
  await prisma.userConcert.deleteMany({ where: { userId: user.id } });
  await prisma.userConcert.createMany({ data: ids.map((concertId) => ({ userId: user.id, concertId, status: 'GOING' as const, createdAt: 0, updatedAt: 0 })) });
}
const fine = async (page: Page) => {
  await noSeriousProblems(page);
  expect(await sideways(page)).toBe(0);
};

test('it is switched on from a concert', async ({ page, user }) => {
  const first = await concertId('Pale Harbour', 'München');
  await going(user, first);
  await page.goto(`/?concert=${first}`);
  await page.getByRole('button', { name: /^Calendar: / }).click();
  await page.getByRole('link', { name: /^Add them automatically/ }).click();
  await expect(page).toHaveURL(TAB);
  await expect(page.getByText('1 concert would be in it now.')).toBeVisible();
  await fine(page);
  await switchOn(page, user);
  await expect(page).toHaveURL(TAB); // it isn't said again
  await expect(page.getByText(/^1 concert in it\. Last look: /)).toBeVisible();
  await expect(page.getByText(`On: ${user.username}@example.com`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Google Calendar' })).toHaveAttribute('href', `https://calendar.google.com/calendar/r?authuser=${user.username}%40example.com`);
  await fine(page);
  expect((await there(page, user.username)).map((c) => c.summary)).toEqual(['Concerts']);
  expect(await titles(page, user.username)).toEqual(['Pale Harbour, München']);
});

test('once it is on, the menu of a concert says how it gets into it', async ({ page, user }) => {
  await going(user);
  await connectCalendar(page, user);
  await page.goto(`/?concert=${await concertId('Ashen Meridian', 'Wien')}`);
  await panel(page).getByRole('button', { name: /^Calendar: / }).click();
  await expect(page.getByRole('link', { name: 'Google Calendar Or mark it as Going: it gets into “Concerts” by itself' })).toBeVisible();
  await fine(page);
});

test('once it is on, a concert marked as Going gets into it', async ({ page, user }) => {
  const [first, second] = [await concertId('Pale Harbour', 'München'), await concertId('Ashen Meridian', 'Wien')];
  await going(user, first);
  await connectCalendar(page, user);
  await page.goto(`/?concert=${second}`);
  const calendar = panel(page).getByRole('button', { name: /^Calendar: / });
  await pressMark(page, mark(panel(page), 'Going'));
  await expect.poll(() => titles(page, user.username)).toEqual([expect.stringContaining('Ashen Meridian'), 'Pale Harbour, München']);
  await calendar.click();
  await expect(page.getByRole('link', { name: /^In your Google Calendar/ })).toBeVisible();
  await fine(page);
});

test('once it is on, a concert no longer marked as Going leaves it', async ({ page, user }) => {
  const [first, second] = [await concertId('Pale Harbour', 'München'), await concertId('Ashen Meridian', 'Wien')];
  await going(user, first, second);
  await connectCalendar(page, user);
  await page.goto(`/concerts/${first}`);
  await pressMark(page, mark(page, 'Going'));
  await expect.poll(() => titles(page, user.username)).toEqual([expect.stringMatching(/^Ashen Meridian.*, Wien$/)]);
});

test('allowed, but Google does not let the app in: no word of success', async ({ page, user }) => {
  await going(user, await concertId('Pale Harbour', 'München'));
  await trouble(page, user.username, 'off');
  await page.goto(TAB);
  await page.getByRole('link', { name: 'Switch it on' }).click();
  await agree(page, user.username);
  await expect(page.getByRole('alert').filter({ hasText: 'the Google Calendar API is not switched on in the Google project of this server' })).toBeVisible();
  await expect(page.getByText(/^Nothing in it yet\./)).toBeVisible();
  await expect(page.getByText('“Concerts” is in your Google Calendar now.')).toHaveCount(0);
  await trouble(page, user.username, '');
  await page.getByRole('button', { name: 'Look now' }).click();
  await expect(page.getByText(/^1 concert in it\./)).toBeVisible();
});

test('while the concerts are still on their way, it says that', async ({ page, user }) => {
  await going(user, await concertId('Pale Harbour', 'München'));
  let busy = true;
  await page.route('**/api/settings/calendar', async (route) => {
    const answer = await route.fetch();
    const state = await answer.json();
    await route.fulfill({ response: answer, json: { ...state, calendar: state.calendar && { ...state.calendar, busy } } });
  });
  await page.goto(TAB);
  await page.getByRole('link', { name: 'Switch it on' }).click();
  await agree(page, user.username);
  await expect(page.getByText('Putting your concerts there…')).toBeVisible();
  const done = page.getByText('“Concerts” is in your Google Calendar now.');
  await expect(done).toHaveCount(0);
  busy = false;
  await expect(done).toBeVisible();
  await expect(page.getByText(/^1 concert in it\./)).toBeVisible();
});

test('a permission left out or refused at Google changes nothing', async ({ page, user }) => {
  await page.goto(TAB);
  await page.getByRole('link', { name: 'Switch it on' }).click();
  await page.getByLabel('Make calendars and change them').uncheck();
  await agree(page, user.username);
  await expect(page.getByRole('alert').filter({ hasText: 'that box was left empty' })).toBeVisible();
  await page.getByRole('link', { name: 'Switch it on' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "You didn't allow it on Google's page" })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Switch it on' })).toBeVisible();
  expect(await there(page, user.username)).toEqual([]);
});

test('it is for the account they sign in with', async ({ page, user }) => {
  await prisma.identity.create({ data: { userId: user.id, provider: 'google', subject: `sub-${user.username}`, name: `${user.username}@example.com`, createdAt: 0 } });
  await page.goto(TAB);
  await page.getByRole('link', { name: 'Switch it on' }).click();
  await expect(page.getByLabel('Account')).toHaveValue(user.username); // the app has said which one
  await agree(page, `${user.username}-other`);
  await expect(page.getByRole('alert').filter({ hasText: 'You sign in here with another Google account.' })).toBeVisible();
  expect(await there(page, `${user.username}-other`)).toEqual([]);
});

test('when Google does not let the app in any more, the settings say so until it does', async ({ page, user }) => {
  await going(user, await concertId('Pale Harbour', 'München'));
  await connectCalendar(page, user);
  await page.goto(TAB);
  const look = page.getByRole('button', { name: 'Look now' });
  await trouble(page, user.username, 'off');
  await look.click();
  await expect(page.getByRole('alert').filter({ hasText: 'the Google Calendar API is not switched on in the Google project of this server' })).toBeVisible();
  await fine(page);
  await trouble(page, user.username, '');
  await look.click();
  await expect(page.getByText("doesn't let the app into your calendar")).toHaveCount(0);
  await expect(page.getByText(/^1 concert in it\./)).toBeVisible();
});

test('a calendar deleted at Google is made again', async ({ page, user }) => {
  await going(user, await concertId('Pale Harbour', 'München'));
  await connectCalendar(page, user);
  await page.goto(TAB);
  await trouble(page, user.username, 'deleted');
  await page.getByRole('button', { name: 'Look now' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'You have deleted “Concerts” in Google Calendar' })).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Make it again' }).click();
  await expect(page.getByText(/^1 concert in it\./)).toBeVisible();
  expect(await titles(page, user.username)).toEqual(['Pale Harbour, München']);
});

test('when the permission is over, they hear of it, and allow it again', async ({ page, user }) => {
  await going(user, await concertId('Pale Harbour', 'München'));
  await connectCalendar(page, user);
  await page.goto(TAB);
  await trouble(page, user.username, 'ended');
  await page.getByRole('button', { name: 'Look now' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The permission is over' })).toBeVisible();
  await fine(page);
  // They hear of it, wherever they are, and the message leads back here
  await page.goto('/notifications');
  await page.getByText(/^Google Calendar is no longer connected/).click();
  await expect(page).toHaveURL(TAB);
  await page.getByRole('link', { name: 'Allow it again' }).click();
  await agree(page, user.username);
  await expect(page.getByText(/^1 concert in it\./)).toBeVisible();
  expect(await there(page, user.username)).toHaveLength(1); // the same calendar
});

test('it is switched off, the calendar stays, and the same one goes on', async ({ page, user }) => {
  await going(user, await concertId('Pale Harbour', 'München'));
  await connectCalendar(page, user);
  await page.goto(TAB);
  const off = page.getByRole('button', { name: 'Switch it off' });
  await off.click();
  await fine(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Switch it off?')).toHaveCount(0);
  await expect(page.getByText(/^1 concert in it\./)).toBeVisible();
  await off.click();
  await expect(page.getByText("The app keeps Google's permission until you disconnect Google")).toBeVisible();
  await page.getByRole('button', { name: 'Keep the calendar there' }).click();
  await expect(page.getByRole('link', { name: 'Switch it on' })).toBeVisible();
  expect(await titles(page, user.username)).toEqual(['Pale Harbour, München']);

  await switchOn(page, user);
  expect(await there(page, user.username)).toHaveLength(1);
});

test('it is switched off, and the calendar is deleted at Google, too', async ({ page, user, allowErrors }) => {
  allowErrors(/502/);
  await going(user, await concertId('Pale Harbour', 'München'));
  await connectCalendar(page, user);
  await page.goto(TAB);
  await trouble(page, user.username, 'down');
  await page.getByRole('button', { name: 'Switch it off' }).click();
  await page.getByRole('button', { name: 'Delete it there too' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "Google didn't delete the calendar" })).toBeVisible();
  await trouble(page, user.username, '');
  await page.getByRole('button', { name: 'Delete it there too' }).click();
  await expect(page.getByRole('link', { name: 'Switch it on' })).toBeVisible();
  expect(await there(page, user.username)).toEqual([]);
});

test('disconnecting Google ends it, too, and the calendar stays', async ({ page, user }) => {
  await going(user, await concertId('Pale Harbour', 'München'));
  await connectCalendar(page, user);
  await page.goto(TAB);
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(page.getByText('It also keeps your calendar “Concerts”.')).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect Google' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Your calendar “Concerts” stays there as it is now.' })).toBeVisible();
  expect(await prisma.googleCalendar.count({ where: { userId: user.id } })).toBe(0);
  expect(await there(page, user.username)).toHaveLength(1);
});

test('in the dark, too', async ({ page, user }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(TAB);
  await expect(page.getByRole('link', { name: 'Switch it on' })).toBeVisible();
  expect(await lightInTheDark(page)).toEqual([]);
  await connectCalendar(page, user);
  await page.goto(TAB);
  await expect(page.getByRole('button', { name: 'Switch it off' })).toBeVisible();
  await fine(page);
  await page.getByRole('button', { name: 'Switch it off' }).click();
  await fine(page);
  expect(await lightInTheDark(page)).toEqual([]);
});

test.describe('for an admin', () => {
  test.use({ role: 'ADMIN' });
  test('a server without an app at Google says so, and offers nothing', async ({ page }) => {
    const id = await concertId('Pale Harbour', 'München');
    await page.route('**/api/settings/calendar', async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...(await answer.json()), available: false } });
    });
    await page.route(`**/api/concerts/${id}`, async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...(await answer.json()), googleCalendar: null } });
    });
    await page.goto(TAB);
    await expect(page.getByText("Google isn't set up on this server.")).toBeVisible();
    await expect(page.getByRole('link', { name: "Enter the app's ID and secret" })).toHaveAttribute('href', '/admin/settings');
    await expect(page.getByRole('link', { name: 'Switch it on' })).toHaveCount(0);
    await fine(page);
    await page.goto(`/?concert=${id}`);
    await panel(page).getByRole('button', { name: /^Calendar: / }).click();
    await expect(page.getByRole('link', { name: 'Google Calendar', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: /^Add them automatically/ })).toHaveCount(0);
  });
});

test('it is offered once, at the first concert they go to', async ({ page, user }) => {
  await going(user);
  const [first, second] = [await concertId('Pale Harbour', 'München'), await concertId('Ashen Meridian', 'Wien')];
  await page.goto(`/?concert=${first}`);
  const offer = page.getByRole('region', { name: 'Have it in your Google Calendar?' });
  await pressMark(page, mark(panel(page), 'Interested'));
  await pressMark(page, mark(panel(page), 'Going'));
  await expect(offer).toBeVisible();
  await fine(page);
  await expect(offer.getByRole('link', { name: 'Yes, connect it' })).toHaveAttribute('href', '/api/google/connect?to=calendar');
  await offer.getByRole('button', { name: 'No, thanks' }).click();
  await expect(offer).toHaveCount(0);

  await going(user);
  await page.goto(`/?concert=${second}`);
  const answer = page.waitForResponse('**/api/settings/calendar/offer');
  await pressMark(page, mark(panel(page), 'Going'));
  expect(await (await answer).json()).toEqual({ offer: false });
  await expect(offer).toHaveCount(0);
});
