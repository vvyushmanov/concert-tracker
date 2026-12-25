'use client';

import { useSyncExternalStore } from 'react';

const never = () => () => {};

/**
 * A value only the browser knows (its time zone, what it can do): `server` for the server's HTML and the
 * first render, so that the two agree. `read` must give the same value each time for the same thing.
 */
export function useBrowserValue<T extends string | number | boolean | null>(read: () => T, server: T): T {
  return useSyncExternalStore(never, read, () => server);
}
