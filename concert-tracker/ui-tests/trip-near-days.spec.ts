/** Concerts just before and after a trip's days are named, and taken with one press (#406). */
import type { Page } from '@playwright/test';
import { dayText } from '../lib/trips/view';
import { expect, noSeriousProblems, prisma, sideways, test } from './fixtures';
import { on, savedWith, shows, span } from './trip-shows';

const near = (page: Page) => page.getByRole('region', { name: 'Just before and after these days' });

test('a favorite three days before a concert on a Sunday is named, and the trip moves to have both', async ({ page, user }) => {
  const { Alder, Birch } = await shows(user, { Alder: { city: 'Wien', day: 8 }, Birch: { city: 'Wien', day: 5, favorite: true } });
  await page.goto(`/trips/plan?must=${Alder.id}`);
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
