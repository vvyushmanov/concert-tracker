/** What a user says about a concert (UserConcert). Server only. */
import type { ConcertStatus } from '@prisma/client';
import { resolveConcertId } from '@/lib/concertAlias';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';

/**
 * Store it → the id of the concert it is stored for. The id of a concert that was merged away means the
 * one it went into, also when that happens at this very moment (lib/duplicates.ts): the write waits for
 * the merge, finds the concert gone, and the next try looks the id up again.
 */
export const saveMark = (userId: number, id: number, said: { status?: ConcertStatus; notes?: string | null; isPrivate?: boolean }): Promise<number> =>
  retryWrite(async () => {
    const concertId = await resolveConcertId(id);
    const now = Math.floor(Date.now() / 1000);
    await prisma.userConcert.upsert({
      where: { userId_concertId: { userId, concertId } },
      update: { ...said, updatedAt: now }, // undefined: stays as it is
      create: { userId, concertId, ...said, createdAt: now, updatedAt: now },
    });
    return concertId;
  });
