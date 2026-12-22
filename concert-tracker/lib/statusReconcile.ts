/**
 * Take over marks written by the image before #35, which knows only
 * `UserConcert.interested`. This code always writes `status` and `interested`
 * together, so a row where they disagree was last touched by that image: during
 * a rollout, when both pods serve for a while, or after a rollback.
 *
 * Runs at server start (a roll-forward after a rollback) and once more when the
 * old pod is surely gone. Goes away with the column (#86).
 */
import { prisma } from '@/lib/prisma';

/** A rollout switches pods well within this time (the startup probe allows 2 min). */
const OLD_POD_GONE_MS = 5 * 60 * 1000;

/** Bring `status` in step with `interested`; returns how many rows changed. */
export async function reconcileStatus(): Promise<number> {
  // One statement: a row the running app writes has both columns in step before
  // and after, so it never matches.
  return prisma.$executeRaw`
    UPDATE UserConcert SET status = IF(interested, 'INTERESTED', 'NONE')
    WHERE interested <> (status <> 'NONE')`;
}

async function run(): Promise<void> {
  try {
    const n = await reconcileStatus();
    if (n > 0) console.log(`[status] took over ${n} mark(s) written by the previous version`);
  } catch (e) {
    console.error('[status] could not take over marks from the previous version:', e);
  }
}

export function scheduleStatusReconcile(): void {
  void run();
  setTimeout(() => void run(), OLD_POD_GONE_MS).unref();
}
