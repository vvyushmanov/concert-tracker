/** Requests by who they went to, what became of them and how long they took. In memory, since the start of the process. */

/** Upper ends of the histogram, in seconds. */
export const SECONDS = [0.25, 0.5, 1, 2.5, 5, 10, 30, 60] as const;

export interface RequestStats {
  /** By HTTP status, or a word for what got none. */
  codes: Record<string, number>;
  /** How many took no longer than SECONDS[i], and longer than the one before; at the end those over all of them. */
  took: number[];
  seconds: number;
}

export const noRequests = (): RequestStats => ({ codes: {}, took: Array(SECONDS.length + 1).fill(0), seconds: 0 });

export function countRequest(all: Map<string, RequestStats>, name: string, code: string, seconds: number): void {
  let stats = all.get(name);
  if (!stats) all.set(name, (stats = noRequests()));
  stats.codes[code] = (stats.codes[code] ?? 0) + 1;
  const at = SECONDS.findIndex((most) => seconds <= most);
  stats.took[at < 0 ? SECONDS.length : at]++;
  stats.seconds += seconds;
}
