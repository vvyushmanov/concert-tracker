/**
 * An admin has opened the page of a concert that only the search has found (#348): it is right, or there is no such
 * concert. Our check reads pages and can be taken in: in the trial of December 2026 at least ten concerts that it had
 * confirmed were wrong, and no number had shown it. What is wrong is gone from this artist's source for good, though its
 * page still has it: the weekly look leaves it alone (lib/lookAgain.ts), and so does the next answer about that place
 * (job.ts, lib/ingest/found.ts). What another artist's page says stands, until somebody has looked at that, too
 * (toLookAt in numbersData.ts). When nobody else has it, who has saved it is told that it is no longer listed, as with
 * every other (lib/delisted.ts).
 */
import { cut } from '@/lib/cut';
import { artistOf, FOUND } from '@/lib/ingest/evenings';
import { nothingYet, retell, TRANSACTION } from '@/lib/ingest/retell';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';

export type Word = 'right' | 'wrong';

/** `word`: null takes it back. → was there such a concert to judge, and is it one that users see? */
export function judge(id: number, word: Word | null, why: string | null, now: number): Promise<{ isStored: boolean } | null> {
  return retryWrite(() => prisma.$transaction(async (tx) => {
    const claim = await tx.searchClaim.findUnique({ where: { id }, select: { day: true, country: true, city: true, verdict: true, answer: { select: { artistId: true } } } });
    if (claim?.verdict !== 'confirmed') return null;
    // The answers of other weeks have it, too
    const same = claim.answer.artistId === null ? { id } : { day: claim.day, country: claim.country, city: claim.city, verdict: 'confirmed', answer: { artistId: claim.answer.artistId } };
    await tx.searchClaim.updateMany({ where: same, data: { judged: word, judgedAt: word && now, judgedWhy: word && why ? cut(why, 255) : null } });
    // Any of them may be the stored one: this answer perhaps came while nothing was stored, or isn't handed over yet
    const stored = (await tx.searchClaim.findMany({ where: { ...same, dry: false, sourceId: { not: null } }, select: { sourceId: true } })).map((c) => c.sourceId!);
    const concerts = (await tx.concertSource.findMany({ where: { sourceId: { in: stored } }, select: { concertId: true } })).map((s) => s.concertId);
    const found = await tx.concertSource.findMany({
      where: { concertId: { in: concerts }, OR: stored.map((id) => ({ sourceId: { startsWith: `${FOUND}${artistOf(id)}:` } })), wrongAt: word === 'wrong' ? null : { not: null } },
      select: { sourceId: true, concertId: true, goneAt: true, wrongAt: true },
    });
    for (const { sourceId, goneAt, wrongAt } of found) {
      await tx.concertSource.update({ where: { sourceId }, data: word === 'wrong' ? { wrongAt: now, goneAt: goneAt ?? now }
        // Seen now, by a person: a source that nobody has seen for two weeks says nothing (lib/standing.ts). One that its page had dropped before stays gone
        : { wrongAt: null, ...(goneAt === wrongAt && { goneAt: null, listedAt: now }) } });
    }
    for (const concertId of new Set(found.map((s) => s.concertId))) await retell(tx, concertId, nothingYet());
    return { isStored: found.length > 0 };
  }, TRANSACTION));
}
