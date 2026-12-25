/**
 * An admin has opened the page of a concert that only the search has found (#348): it is right, or there is no such
 * concert. Our check reads pages and can be taken in: in the trial of December 2026 at least ten concerts that it had
 * confirmed were wrong, and no number had shown it. What is wrong is gone from its sources for good, though its page
 * still has it: the weekly look leaves it alone (lib/lookAgain.ts), and so does the next answer (job.ts, lib/ingest/found.ts).
 * Who has saved it is told that it is no longer listed, as with every other (lib/delisted.ts).
 */
import { cut } from '@/lib/cut';
import { FOUND } from '@/lib/ingest/evenings';
import { nothingYet, retell, TRANSACTION } from '@/lib/ingest/retell';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';

export type Word = 'right' | 'wrong';

/** `word`: null takes it back. → was there such a concert to judge, and is it one that users see? */
export function judge(id: number, word: Word | null, why: string | null, now: number): Promise<{ isStored: boolean } | null> {
  return retryWrite(() => prisma.$transaction(async (tx) => {
    const claim = await tx.searchClaim.findUnique({ where: { id }, select: { day: true, country: true, city: true, sourceId: true, dry: true, verdict: true, answer: { select: { artistId: true } } } });
    if (claim?.verdict !== 'confirmed') return null;
    // The answers of other weeks have it, too
    const same = claim.answer.artistId === null ? { id } : { day: claim.day, country: claim.country, city: claim.city, verdict: 'confirmed', answer: { artistId: claim.answer.artistId } };
    await tx.searchClaim.updateMany({ where: same, data: { judged: word, judgedAt: word && now, judgedWhy: word && why ? cut(why, 255) : null } });
    const row = claim.sourceId === null || claim.dry ? null : await tx.concertSource.findUnique({ where: { sourceId: claim.sourceId }, select: { concertId: true } });
    if (!row) return { isStored: false };
    const found = { concertId: row.concertId, sourceId: { startsWith: FOUND } };
    const { count } = word === 'wrong'
      ? await tx.concertSource.updateMany({ where: { ...found, wrongAt: null }, data: { wrongAt: now, goneAt: now } })
      : await tx.concertSource.updateMany({ where: { ...found, wrongAt: { not: null } }, data: { wrongAt: null, goneAt: null } });
    if (count > 0) await retell(tx, row.concertId, nothingYet());
    return { isStored: count > 0 };
  }, TRANSACTION));
}
