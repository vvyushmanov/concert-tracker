import { prisma } from '@/lib/prisma';

/** Names by lower-case code, for a chosen country without a concert on the page (lib/concertFilters.ts). */
export async function getCountryNames(): Promise<Record<string, string>> {
  const countries = await prisma.country.findMany({ select: { code: true, name: true } });
  return Object.fromEntries(countries.map(({ code, name }) => [code.toLowerCase(), name]));
}
