/** `run` for each of them, at most `atOnce` at a time, so that others get their turn. Until `signal` says stop. */
export async function inTurns<T>(items: T[], atOnce: number, run: (item: T, index: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
      const i = next++;
      await run(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
}
