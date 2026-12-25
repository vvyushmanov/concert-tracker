import type { Country, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { countryCalled, resolveCountry } from '@/lib/countryNames';
import { retryWrite } from '@/lib/retryWrite';

/** The text names no country. */
export class UnknownCountryError extends Error {
  constructor(text: string) {
    super(`unknown country '${text}'`);
  }
}

/** Finds or creates the country people call `text`. `find`: by which names. */
export async function countryOf(tx: Prisma.TransactionClient, text: string, find = resolveCountry): Promise<{ country: Country; created: boolean }> {
  const input = text.trim();
  // By its stored name first: that may be one ISO doesn't know.
  let country = await tx.country.findUnique({ where: { name: input } });
  if (country) return { country, created: false };
  const known = find(input);
  if (!known) throw new UnknownCountryError(input);
  country = await tx.country.findUnique({ where: { code: known.code } });
  if (country) return { country, created: false };
  const now = Math.floor(Date.now() / 1000);
  return { country: await tx.country.create({ data: { ...known, createdAt: now, updatedAt: now } }), created: true };
}

/**
 * countryOf() and, for a user, puts it on their list.
 * One transaction: there is never a new country that nobody has because the second step failed.
 */
export async function addCountry(text: string, userId?: number): Promise<{ country: Country; created: boolean }> {
  return retryWrite(() =>
    prisma.$transaction(async (tx) => {
      const { country, created } = await countryOf(tx, text, countryCalled);
      if (userId !== undefined) {
        const key = { userId, countryId: country.id };
        const now = Math.floor(Date.now() / 1000);
        await tx.userActiveCountry.upsert({ where: { userId_countryId: key }, create: { ...key, createdAt: now, updatedAt: now }, update: {} });
      }
      return { country, created };
    })
  );
}

/** What to tell whoever added it. */
export const addedMessage = ({ country: { name, code }, created }: { country: Country; created: boolean }) =>
  created ? `Added ${name} (${code})` : `Country ${name} (${code}) already exists`;
