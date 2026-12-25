/**
 * The last step of the setup (#359): what makes the app better for this user and isn't done yet. With
 * nothing left there is no such step. Server only.
 */
import { getAccountState } from '@/lib/account';
import { homeCountry } from '@/lib/closer';
import { getHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { STEPS, type Step } from '@/lib/setupSteps';
import { getVisas, passportChoices } from '@/lib/trips/visaSettings';

export interface PassportQuestion {
  passports: { code: string; name: string }[];
  /** Whose concerts they see, without the one they live in: "de". */
  countries: { code: string; name: string }[];
}
export interface More {
  /** Null: connected, or this server has no app at Google. `password`: they have one. */
  google: { password: boolean } | null;
  /** Null: set, or it would say nothing: no home city, or no other country. */
  passport: PassportQuestion | null;
}

async function passportQuestion(userId: number): Promise<PassportQuestion | null> {
  const [visas, { home }, active] = await Promise.all([
    getVisas(userId), getHome(userId), prisma.userActiveCountry.findMany({ where: { userId }, select: { country: { select: { code: true, name: true } } } }),
  ]);
  if (!home || (visas && visas !== 'lost')) return null;
  const all = active.length > 0 ? active.map((a) => a.country) : await prisma.country.findMany({ select: { code: true, name: true } }); // none chosen: they see all of them
  const own = homeCountry(home);
  const countries = all.map(({ code, name }) => ({ code: code.toLowerCase(), name })).filter((c) => c.code !== own).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return countries.length > 0 ? { passports: passportChoices(), countries } : null;
}

export async function getMore(userId: number): Promise<More> {
  const [account, passport] = await Promise.all([getAccountState(userId), passportQuestion(userId)]);
  return { google: account?.google.available && !account.google.name ? { password: account.password } : null, passport };
}

/** The steps this user has, asked at one of them. Before the city and the countries are answered, the passport may still come. */
export async function stepsFor(userId: number, at: Step, more: More): Promise<Step[]> {
  let last = more.google !== null || more.passport !== null;
  if (!last && (at === 'city' || at === 'countries')) {
    const visas = await getVisas(userId);
    last = visas === null || visas === 'lost';
  }
  return last ? [...STEPS] : STEPS.filter((s) => s !== 'more');
}
