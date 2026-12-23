import { prisma } from '@/lib/prisma';

/**
 * Map an id from an old link to the surviving concert id. Duplicate concerts
 * that were merged leave a ConcertAlias(oldId -> concertId); aliases are
 * flattened when written, so one lookup is enough. An unknown id comes back
 * unchanged, so the caller's normal 404 path runs.
 */
export const resolveConcertId = async (id: number): Promise<number> => (await findConcertId(id)) ?? id;

/** The same, but null for an unknown id. */
export async function findConcertId(id: number): Promise<number | null> {
  const exists = await prisma.concert.findUnique({ where: { id }, select: { id: true } });
  if (exists) return id;
  const alias = await prisma.concertAlias.findUnique({ where: { oldId: id }, select: { concertId: true } });
  return alias?.concertId ?? null;
}
