/**
 * One after the other for one user (#237, #326): two at once would each put the same thing there. What
 * runs in another process, during a rollout, it doesn't see. Server only.
 */

type Turns = Map<number, Promise<unknown>>;

/** `what`: one row of turns each. On globalThis: the start-up hook and the routes are separate bundles. */
export function turnsFor(what: string) {
  const last: Turns = ((globalThis as { __turns?: Record<string, Turns> }).__turns ??= {})[what] ??= new Map();
  return {
    isBusy: (userId: number) => last.has(userId),
    async inTurn<T>(userId: number, work: () => Promise<T>): Promise<T> {
      const before = last.get(userId) ?? Promise.resolve();
      const mine = before.catch(() => {}).then(work);
      last.set(userId, mine);
      try {
        return await mine;
      } finally {
        if (last.get(userId) === mine) last.delete(userId);
      }
    },
  };
}
