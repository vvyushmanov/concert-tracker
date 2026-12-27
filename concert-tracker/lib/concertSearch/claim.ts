/**
 * A concert somebody has named, as the page check (lib/pageCheck) wants to hear of it. The new answer of a search and
 * the weekly look at what was found before (lib/lookAgain.ts) ask with the same words: what the one finds by a name
 * that the other doesn't know would be stored on Monday and gone on Sunday.
 *
 * Reads only. Server only.
 */
import { namesOf, placeOf } from '@/lib/places';
import { prisma } from '@/lib/prisma';
import { fold } from '@/lib/sameShow';

/** Shorter names of a place are codes and scraps of other alphabets (CGN, "par"). Its own name counts all the same: Ulm. */
const SHORTEST = 4;

/** The city with its suburbs, in every spelling that is stored, and in all languages of the list of places: Praga, Köln, Genève. */
export async function namesOfCity(countryCode: string, city: string): Promise<string[]> {
  const place = placeOf(countryCode, city);
  const same = await prisma.cityMapping.findMany({
    where: { countryObj: { code: countryCode }, OR: [{ originalCity: city }, ...(place ? [{ geonameId: place.id }] : [])] },
    select: { cityNormalized: { select: { cityMappings: { select: { originalCity: true } } } } },
  });
  const inOtherLanguages = place ? [place.name, ...namesOf(countryCode, place).filter((name) => name.length >= SHORTEST)] : [];
  return [...new Set([city, ...same.flatMap((m) => m.cityNormalized.cityMappings.map((c) => c.originalCity)), ...inOtherLanguages])];
}

/** Other artists whose names contain this one. */
export async function longerNamesOf(artist: string): Promise<string[]> {
  const all = await prisma.artist.findMany({ where: { name: { contains: artist } }, select: { name: true } });
  return all.map((a) => a.name).filter((name) => fold(name) !== fold(artist));
}
