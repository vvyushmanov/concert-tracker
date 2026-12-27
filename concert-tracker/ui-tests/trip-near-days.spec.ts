/** Concerts just before and after a trip's days are named, and taken with one press (#406). */
import type { Page } from '@playwright/test';
import { concertDayKey, serverToday } from '../lib/concertDates';
import { dayText } from '../lib/trips/view';
import { SCHENGEN } from '../lib/trips/visas';
import { setVisas } from '../lib/trips/visaSettings';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
import { DAY, fares, on, savedWith, shows, span } from './trip-shows';

const near = (page: Page) => page.getByRole('region', { name: 'Just before and after these days' });

test('a favorite three days before a concert on a Sunday is named, and the trip moves to have both', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 8 }, Birch: { city: 'Wien', day: 5, favorite: true } });
  await page.goto(`/trips/plan?must=${Alder.id}&len=week`);
  await expect(page.getByText(span(7, 15)).first()).toBeVisible();
  const row = near(page).getByRole('listitem');
  await expect(row).toContainText(`${Birch.name}, Wien, ${dayText(on(5))}`);
  await expect(row).toContainText(`Leave ${dayText(on(4))}, return ${dayText(on(12))}`);
  await noSeriousProblems(page);
  expect(await sideways(page), 'scrolls sideways').toBe(0);

  await row.getByRole('button', { name: `Add ${Birch.name}` }).click();
  await expect(page.getByRole('button', { name: `Take out ${Birch.name}` })).toBeVisible();
  await expect(page.getByRole('button', { name: `Take out ${Alder.name}` })).toBeVisible();
  await expect(page.getByText(span(4, 12)).first()).toBeVisible();
  await expect(near(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row).toContainText(Birch.name);
});

test('a saved trip names those before and after it, without a concert one must see', async ({ page, user }) => {
  const list = await shows(user, {
    Alder: { city: 'Wien', day: 2 }, Birch: { city: 'Wien', day: 6 }, Cedar: { city: 'Wien', day: 9 }, Dogwood: { city: 'Wien', day: 10, plays: 10 }, Elm: { city: 'Wien', day: -2, favorite: true },
    Fir: { city: 'Wien', day: 11, plays: 5 }, Gorse: { city: 'Athens', day: 9, favorite: true }, Hazel: { city: 'Wien', day: 17, favorite: true },
  });
  const id = await savedWith(user, [list.Alder.id, list.Birch.id]);
  await page.goto(`/trips/${id}`);
  const rows = near(page).getByRole('listitem');
  // The three best by day; none by plane, nor more than a week away
  await expect(rows).toHaveText([list.Elm.name, list.Cedar.name, list.Dogwood.name].map((name) => new RegExp(name)));
  await near(page).getByRole('button', { name: '1 more concert' }).click();
  await expect(rows).toHaveCount(4);
  await expect(rows.last()).toContainText(list.Fir.name);

  const done = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/trips/${id}`) && r.ok());
  await rows.nth(1).getByRole('button', { name: `Add ${list.Cedar.name}` }).click();
  await done;
  await expect(page.getByRole('button', { name: `Take out ${list.Cedar.name}` })).toBeVisible();
  const trip = await prisma.trip.findUniqueOrThrow({ where: { id }, include: { concerts: true } });
  expect([trip.dayOut, trip.dayBack, trip.concerts.length]).toEqual([on(1), on(10), 3]);
});

test('what it costs more, and a visa that ends before the trip would then', async ({ page, user }) => {
  // They live outside the Schengen countries
  await prisma.userSetting.updateMany({ where: { userId: user.id, key: 'HOME_CITY' }, data: { value: JSON.stringify({ name: 'Istanbul, Turkey', lat: 41.0082, lon: 28.9784 }) } });
  await setVisas(user.id, { passport: 'tr', own: { [SCHENGEN]: { say: 'have', until: on(9), weeks: null } } });
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 2 }, Birch: { city: 'Wien', day: 6 }, Cedar: { city: 'Wien', day: 9 } });
  await page.goto(`/trips/${await savedWith(user, [Alder.id, Birch.id])}`);
  const row = near(page).getByRole('listitem');
  await expect(row).toContainText(`${Cedar.name}, Wien, ${dayText(on(9))}`);
  // One night more, at their usual price; and a new visa, six weeks before the new first day
  await expect(row).toContainText(`Leave ${dayText(on(1))}, return ${dayText(on(10))} · about €70 more`);
  await expect(row).toContainText(`Visa: apply by ${dayText(on(1) - 42 * DAY).replace(/^\w+ /, '')}`);
  await noSeriousProblems(page);
});

test('in a week the app has found, those near its days follow when the days move', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 17, favorite: true } });
  await page.goto(`/trips/plan?out=${concertDayKey(on(0))}&back=${concertDayKey(on(8))}&with=${Alder.id}`);
  await expect(page.getByText(span(0, 8)).first()).toBeVisible();
  await expect(near(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Return a day later' }).click();
  await page.getByRole('button', { name: 'Return a day later' }).click();
  await expect(near(page).getByRole('listitem')).toContainText(Birch.name);
});

test('what it costs more is worked out from the price of the flights, once that is known', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 2 }, Birch: { city: 'Wien', day: 6 }, Cedar: { city: 'Wien', day: 9 } });
  const id = await savedWith(user, [Alder.id, Birch.id]);
  await page.goto(`/trips/${id}`);
  const row = near(page).getByRole('listitem').filter({ hasText: Cedar.name });
  await expect(row).toContainText('about €70 more');
  await fares(user, id, [Alder, Birch], [[0, 5]]);
  await page.reload();
  // Other days have the estimate again, which is more than €5
  await expect(row).toContainText(/about €\d{3} more/);
});

test('a trip that has begun gets longer, and keeps its first day', async ({ page, user }) => {
  const now = (serverToday() - on(0)) / DAY;
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: now + 1 }, Birch: { city: 'Wien', day: now + 5, favorite: true } });
  const id = await savedWith(user, [Alder.id]);
  await prisma.trip.update({ where: { id }, data: { dayOut: on(now - 2), dayBack: on(now + 3) } });
  await page.goto(`/trips/${id}`);
  const done = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/trips/${id}`) && r.ok());
  await near(page).getByRole('button', { name: `Add ${Birch.name}` }).click();
  await done;
  const trip = await prisma.trip.findUniqueOrThrow({ where: { id }, include: { concerts: true } });
  expect([trip.dayOut, trip.dayBack, trip.concerts.length]).toEqual([on(now - 2), on(now + 6), 2]);
});

test('a concert of the trip that was put off to the evening of another one hides nothing', async ({ page, user }) => {
  const { Alder, Birch, Cedar } = await shows(user, { Alder: { city: 'Wien', day: 4 }, Birch: { city: 'Wien', day: 4 }, Cedar: { city: 'Wien', day: 9 } });
  await page.goto(`/trips/${await savedWith(user, [Alder.id, Birch.id])}`);
  await expect(page.getByText('no longer fits this trip')).toBeVisible();
  await near(page).getByRole('button', { name: `Add ${Cedar.name}` }).click();
  await expect(page.getByRole('button', { name: `Take out ${Cedar.name}` })).toBeVisible();
});
