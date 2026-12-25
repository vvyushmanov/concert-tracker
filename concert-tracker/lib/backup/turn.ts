/**
 * One backup at a time is made or read, of all users (#326): a large one takes some hundred MB meanwhile.
 * The others wait. Nothing in it waits for a network. Server only.
 */

export class Busy extends Error {
  readonly name = 'Busy';
}

/** On globalThis: the start-up hook and the routes are separate bundles. */
const state = ((globalThis as { __backupTurn?: { busy: boolean } }).__backupTurn ??= { busy: false });

/** Throws Busy when it isn't its turn after `waitMs`. */
export async function alone<T>(work: () => Promise<T>, waitMs = 30_000, signal?: AbortSignal): Promise<T> {
  for (const until = Date.now() + waitMs; state.busy; await new Promise((resolve) => setTimeout(resolve, 100))) {
    signal?.throwIfAborted();
    if (Date.now() > until) throw new Busy();
  }
  state.busy = true;
  try {
    return await work();
  } finally {
    state.busy = false;
  }
}
