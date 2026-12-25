/** For a message: "0.5 s", "2 min". */
export const span = (s: number) => (s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`);

/**
 * Waits for `work`, but not for ever: after `stop` seconds its signal tells it to end, and after `giveUp`
 * seconds nobody waits any more, whatever it still does. Both throw.
 */
export async function withDeadline<T>({ stop, giveUp }: { stop: number; giveUp: number }, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const told = new AbortController();
  const timers: NodeJS.Timeout[] = [];
  const gaveUp = new Promise<never>((_, reject) => {
    timers.push(
      setTimeout(() => told.abort(new Error(`stopped after ${span(stop)}`)), stop * 1000),
      setTimeout(() => reject(new Error(`told to stop after ${span(stop)}, and is still at work`)), giveUp * 1000),
    );
  });
  try {
    return await Promise.race([work(told.signal), gaveUp]);
  } finally {
    timers.forEach(clearTimeout);
  }
}
