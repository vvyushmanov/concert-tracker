/** Waiting for a provider: pauses between requests. The tests replace `clock`, so that they don't wait. */
import { setTimeout as wait } from 'node:timers/promises';

export const clock = {
  /** Milliseconds, as Date.now(). */
  now: (): number => Date.now(),
  /** Throws when `signal` ends it. */
  sleep: async (ms: number, signal?: AbortSignal): Promise<void> => {
    await wait(ms, undefined, { signal });
  },
};

/** When each provider may be asked next. On globalThis: the routes and the start-up hook are separate bundles, and a provider counts them as one. */
const next = ((globalThis as { __providerTurns?: Map<string, number> }).__providerTurns ??= new Map<string, number>());

/**
 * Wait until a provider that wants its requests `apartMs` apart may be asked, and take that turn.
 * Everybody who asks it in this process queues here: a job, and a user who looks up a city meanwhile.
 */
export async function takeTurn(provider: string, apartMs: number, signal?: AbortSignal): Promise<void> {
  const now = clock.now();
  const booked = next.get(provider) ?? 0;
  // A clock that was set back must not block it: nobody has booked a turn an hour ahead
  const at = booked > now && booked < now + 3_600_000 ? booked : now;
  next.set(provider, at + apartMs);
  if (at > now) await clock.sleep(at - now, signal);
}
