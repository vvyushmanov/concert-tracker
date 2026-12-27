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

/** Other artists whose names contain one of these, which are all of one artist. */
export async function longerNamesOf(names: string[]): Promise<string[]> {
  const all = await prisma.artist.findMany({ where: { OR: names.map((name) => ({ name: { contains: name } })) }, select: { name: true } });
  return all.map((a) => a.name).filter((name) => !names.some((own) => fold(name) === fold(own)));
}

/** What pages call an artist besides the name we have (lib/artistNames.ts), as MusicBrainz said when it was last asked. */
export async function namesOfArtist(artistId: number): Promise<string[]> {
  const row = await prisma.artistSearch.findUnique({ where: { artistId }, select: { names: true } });
  return row?.names ? JSON.parse(row.names) : [];
}
