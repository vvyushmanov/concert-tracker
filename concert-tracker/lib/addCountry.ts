import type { Country } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { resolveCountry } from '@/lib/countryNames';
import { retryWrite } from '@/lib/retryWrite';

/** The text names no country. */
export class UnknownCountryError extends Error {
  constructor(text: string) {
    super(`unknown country '${text}'`);
  }
}

/**
 * Finds or creates the country people call `text` and, for a user, puts it on their list.
 * One transaction: there is never a new country that nobody has because the second step failed.
 */
export async function addCountry(text: string, userId?: number): Promise<{ country: Country; created: boolean }> {
  const input = text.trim();
  return retryWrite(() =>
    prisma.$transaction(async (tx) => {
      const now = Math.floor(Date.now() / 1000);
      const stamps = { createdAt: now, updatedAt: now };
      // By its stored name first: that may be one ISO doesn't know.
      let country = await tx.country.findUnique({ where: { name: input } });
      let created = false;
      if (!country) {
        const known = resolveCountry(input);
        if (!known) throw new UnknownCountryError(input);
        country = await tx.country.findUnique({ where: { code: known.code } });
        if (!country) {
          country = await tx.country.create({ data: { ...known, ...stamps } });
          created = true;
        }
      }
      if (userId !== undefined) {
        const key = { userId, countryId: country.id };
        await tx.userActiveCountry.upsert({ where: { userId_countryId: key }, create: { ...key, ...stamps }, update: {} });
      }
      return { country, created };
    })
  );
}

/** What to tell whoever added it. */
export const addedMessage = ({ country: { name, code }, created }: { country: Country; created: boolean }) =>
  created ? `Added ${name} (${code})` : `Country ${name} (${code}) already exists`;
