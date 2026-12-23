/** What runs in this process now, so that nobody starts it twice. A script's deadline (lib/runScript.ts) ends each. */

/** Users whose metadata refresh is running. */
export const refreshingUsers = new Set<number>();
