/**
 * The setup a new user is taken through at their first sign-in (#198): home city, countries, artists,
 * messages. Everything in it is an ordinary setting, saved at once, so it can be left at any point.
 * The row SETUP says where they are. No row: it is over, or they are from before it existed. Server only.
 */
import { earliestToday } from '@/lib/concertDates';
import { resolveCountry } from '@/lib/countryNames';
import { getHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { isStep, STEPS, type Step } from '@/lib/setupSteps';

const KEY = 'SETUP';
/** The row of a new user (lib/users.ts). */
export const SETUP_SETTING = { key: KEY, value: STEPS[0] as string, valueType: 'string' };

/** Where they are in it; null: nowhere. */
export async function getSetup(userId: number): Promise<Step | null> {
  const row = await prisma.userSetting.findUnique({ where: { userId_key: { userId, key: KEY } }, select: { value: true } });
  return row && (isStep(row.value) ? row.value : STEPS[0]);
}

/** Only while it lasts: a late request must not begin it again. */
export async function setSetup(userId: number, step: Step, now: number): Promise<void> {
  await prisma.userSetting.updateMany({ where: { userId, key: KEY }, data: { value: step, updatedAt: now } });
}

export async function endSetup(userId: number): Promise<void> {
  await prisma.userSetting.deleteMany({ where: { userId, key: KEY } });
}

export interface CountryChoice {
  name: string;
  code: string;
  /** Null: nobody has added it here yet. */
  id: number | null;
  chosen: boolean;
}

/** Every country somebody has here, and the one the user lives in, first. */
export async function countryChoices(userId: number): Promise<CountryChoice[]> {
  const [{ home }, rows] = await Promise.all([
    getHome(userId),
    prisma.country.findMany({ include: { userActiveCountries: { where: { userId }, select: { id: true } } }, orderBy: { name: 'asc' } }),
  ]);
  const choices: CountryChoice[] = rows.map(({ id, name, code, userActiveCountries }) => ({ id, name, code, chosen: userActiveCountries.length > 0 }));
  const own = home && resolveCountry(home.name.split(',').at(-1)!.trim()); // "Lisbon, Portugal"
  if (!own) return choices;
  const known = choices.find((c) => c.code === own.code);
  return [known ?? { id: null, name: own.name, code: own.code, chosen: false }, ...choices.filter((c) => c !== known)];
}

export interface ArtistChoice {
  id: number;
  name: string;
  imageUrl: string | null;
  concerts: number;
  following: boolean;
}

/** Who has the most concerts ahead in the user's countries: a start for somebody whose list is empty. */
export async function playingSoon(userId: number, take = 24): Promise<ArtistChoice[]> {
  const active = await prisma.userActiveCountry.findMany({ where: { userId }, select: { countryId: true } });
  const today = earliestToday();
  const most = await prisma.artistConcert.groupBy({
    by: ['artistId'],
    where: {
      isPrimary: true,
      concert: {
        delistedAt: null,
        OR: [{ dateEnd: { gte: today } }, { dateStart: { gte: today } }],
        ...(active.length > 0 && { countryId: { in: active.map((c) => c.countryId) } }), // none chosen: they see all of them
      },
    },
    _count: { concertId: true },
    orderBy: [{ _count: { concertId: 'desc' } }, { artistId: 'asc' }],
    take,
  });
  const artists = await prisma.artist.findMany({
    where: { id: { in: most.map((m) => m.artistId) } },
    select: { id: true, name: true, imageUrl: true, userStats: { where: { userId }, select: { id: true } } },
  });
  return most.flatMap(({ artistId, _count }) => {
    const artist = artists.find((a) => a.id === artistId);
    return artist ? [{ id: artist.id, name: artist.name, imageUrl: artist.imageUrl, concerts: _count.concertId, following: artist.userStats.length > 0 }] : [];
  });
}
