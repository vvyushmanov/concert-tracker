/** At most `atOnce` run at a time, whoever asks: the others wait for their turn. One whose `signal` said stop isn't begun. */
export function inTurns(atOnce: number): <T>(run: () => Promise<T>, signal?: AbortSignal) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (run, signal) => {
    if (running < atOnce) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      signal?.throwIfAborted();
      return await run();
    } finally {
      // The turn goes to the next one, or is free
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
