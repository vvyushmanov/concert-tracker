/**
 * The limit on failed sign-in attempts (#146).
 *
 * After five failures in a row under one username the next attempt has to wait a minute, and after
 * each further failure twice as long, never more than 15 minutes. Where the client's address can be
 * trusted (signIn.ts), the same goes for an address after 20 failures, whatever the usernames.
 *
 * In memory, not in a table: the app is one process, and a restart only gives back the free
 * attempts. A table would cost a migration, a clean-up and a write per attempt for no more.
 */
const MINUTE = 60_000;
const MAX_WAIT = 15 * MINUTE;
/** After this long without a failure the count starts anew. */
const FORGET_AFTER = 60 * MINUTE;
/**
 * So that made-up names can't fill the memory. More than can be added before they are forgotten
 * (each costs a password comparison), so nobody pushes out the count of a real one.
 */
const MAX_COUNTS = 100_000;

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
   * How long this attempt has to wait, in ms; 0: go ahead, and call `succeeded` if it does, or
   * `cancel` if there was no telling.
   *
   * It counts as failed from the start: of a hundred sent at once only the first five get through.
   * A refused one doesn't count, so trying again and again doesn't make the wait longer.
   */
  begin(keys: Key[]): { wait: number; succeeded: () => void; cancel: () => void } {
    const now = this.now();
    const wait = Math.max(...keys.map((k) => this.waitFor(k, now)));
    if (wait > 0) return { wait, succeeded: () => {}, cancel: () => {} };

    const before = keys.map(({ id }) => {
      const count = this.current(id, now);
      this.counts.delete(id); // set() puts it at the end only if it's new
      this.counts.set(id, { failures: (count?.failures ?? 0) + 1, last: now });
      return count;
    });
    this.tidy(now);

    // As if this attempt had not been.
    const takeBack = (i: number) => {
      const count = this.counts.get(keys[i].id);
      if (!count) return;
      if (count.failures === 1) return void this.counts.delete(keys[i].id);
      count.failures--;
      // Unless somebody else failed meanwhile, the wait goes by the failure before this attempt.
      if (count.last === now && before[i]) count.last = before[i].last;
    };
    return {
      wait: 0,
      succeeded: () => keys.forEach(({ id, shared }, i) => (shared ? takeBack(i) : this.counts.delete(id))),
      cancel: () => keys.forEach((_, i) => takeBack(i)),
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

// One for the whole process, however many bundles this file ends up in.
const shared = globalThis as unknown as { signInLimit?: SignInLimit };
export const signInLimit = (shared.signInLimit ??= new SignInLimit());

/**
 * One spelling for a username, so that `Admin`, `admin ` and `ádmin` share a count: the database
 * takes them for the same name. (Its column holds 100 characters; NFKD can make 18 of one.)
 */
export const foldUsername = (typed: string) =>
  typed.slice(0, 100).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').trim().slice(0, 100);

/** The wait on its way to the sign-in page, as Auth.js's error code. */
export const waitCode = (wait: number) => `wait-${Math.ceil(wait / MINUTE)}`;

/** What the page says about it; null for any other code. */
export function waitMessage(code: string | null | undefined): string | null {
  const minutes = Number(/^wait-(\d+)$/.exec(code ?? '')?.[1]);
  if (!minutes) return null;
  return `Too many attempts. Wait ${minutes === 1 ? '1 minute' : `${minutes} minutes`}, then try again.`;
}
