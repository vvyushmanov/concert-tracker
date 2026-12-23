/** What runs in this process now, so that nobody starts it twice. A script's deadline (lib/runScript.ts) ends each. */

/** Users whose metadata refresh is running. */
export const refreshingUsers = new Set<number>();

/** The metadata refresh of all artists (admin only). */
export const globalRefresh = { running: false, startTime: 0 };
