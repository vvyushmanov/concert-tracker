/**
 * The limit on failed sign-in attempts (#146).
 *
 * After five failures in a row under one username the next attempt has to wait a minute, and after
 * each further failure twice as long, never more than 15 minutes. After 20 failures the same goes
 * for the address they came from, whatever the usernames.
 *
 * In memory, not in a table: the app is one process, and a restart only gives back the free
 * attempts. A table would cost a migration, a clean-up and a write per attempt for no more.
 */
const MINUTE = 60_000;
const MAX_WAIT = 15 * MINUTE;
/** After this long without a failure the count starts anew. */
const FORGET_AFTER = 60 * MINUTE;
/** So that made-up names and addresses can't fill the memory. */
const MAX_COUNTS = 10_000;

/** What failures are counted under. */
export interface Key {
  id: string;
  /** Failures before the first wait. */
  free: number;
  /** Several people may stand behind it: one of them signing in doesn't clear the others' failures. */
  shared?: boolean;
}

export function signInKeys(name: string, address: string | null, device: string | null): Key[] {
  // A device this user has signed in on before has a count of its own. Otherwise somebody who
  // keeps failing under their name would keep them out (lib/signIn.ts gives out the ids).
  if (device) return [{ id: `device:${device}`, free: 5 }];
  // The address is the client's word unless a proxy sets it. That's enough: a made-up one gets
  // nobody past the limit for the username.
  return [{ id: `name:${name}`, free: 5 }, ...(address ? [{ id: `address:${address}`, free: 20, shared: true }] : [])];
}

interface Count {
  failures: number;
  last: number;
}

export class SignInLimit {
  /** In the order of the last attempt, the oldest first. */
  private counts = new Map<string, Count>();

  constructor(private now: () => number = Date.now) {}

  /**
   * How long this attempt has to wait, in ms; 0: go ahead, and call `succeeded` if it does.
   *
   * It counts as failed from the start: of a hundred sent at once only the first five get through.
   * A refused one doesn't count, so trying again and again doesn't make the wait longer.
   */
  begin(keys: Key[]): { wait: number; succeeded: () => void } {
    const now = this.now();
    const wait = Math.max(...keys.map((k) => this.waitFor(k, now)));
    if (wait > 0) return { wait, succeeded: () => {} };

    const before = keys.map(({ id }) => {
      const count = this.current(id, now);
      this.counts.delete(id); // set() puts it at the end only if it's new
      this.counts.set(id, { failures: (count?.failures ?? 0) + 1, last: now });
      return count;
    });
    this.tidy(now);

    return {
      wait: 0,
      succeeded: () =>
        keys.forEach(({ id, shared }, i) => {
          const count = this.counts.get(id);
          if (!count) return;
          if (!shared || count.failures === 1) return void this.counts.delete(id);
          count.failures--;
          // Unless somebody else failed meanwhile, the wait goes by the failure before this attempt.
          if (count.last === now && before[i]) count.last = before[i].last;
        }),
    };
  }

  get size() {
    return this.counts.size;
  }

  private current(id: string, now: number): Count | undefined {
    const count = this.counts.get(id);
    return count && now - count.last < FORGET_AFTER ? count : undefined;
  }

  private waitFor({ id, free }: Key, now: number): number {
    const count = this.current(id, now);
    if (!count || count.failures < free) return 0;
    return count.last + Math.min(MINUTE * 2 ** (count.failures - free), MAX_WAIT) - now;
  }

  private tidy(now: number) {
    for (const [id, { last }] of this.counts) {
      if (this.counts.size <= MAX_COUNTS && now - last < FORGET_AFTER) break;
      this.counts.delete(id);
    }
  }
}

/**
 * One spelling for a username, so that `Admin`, `admin ` and `ádmin` share a count: the database
 * takes them for the same name. (Its column holds 100 characters.)
 */
export const foldUsername = (typed: string) => typed.slice(0, 100).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').trim();

/** The wait on its way to the sign-in page, as Auth.js's error code. */
export const waitCode = (wait: number) => `wait-${Math.ceil(wait / MINUTE)}`;

/** What the page says about it; null for any other code. */
export function waitMessage(code: string | null | undefined): string | null {
  const minutes = Number(/^wait-(\d+)$/.exec(code ?? '')?.[1]);
  if (!minutes) return null;
  return `Too many attempts. Wait ${minutes === 1 ? '1 minute' : `${minutes} minutes`}, then try again.`;
}
