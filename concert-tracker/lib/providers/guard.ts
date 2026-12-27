/**
 * When a provider is left alone: one ProviderGuard per provider and job run, its pause kept in
 * ProviderCooldown, so that the next run and the other jobs keep to it too.
 *
 *     const guard = await ProviderGuard.load('nominatim', 'Nominatim', tag);
 *     for (const city of cities) {
 *       if (await guard.blocked(signal)) break;       // left for a later run, nothing stored
 *       const result = await geocode(city, signal);
 *       await guard.record(result, signal);
 *       ...
 *     }
 *     guard.problem();                                // for the job's result. null: all went well
 *     guard.down;                                     // and is there work left for another run soon?
 *
 * It pauses after three failures in a row, or at once when the provider asks for more time than we
 * wait inline. One that is only busy (isBusy) is asked on, and paused after ten lookups lost in a
 * row. A refused key ends it for this run only: a new key should work at once.
 */
import { redact } from '@/lib/jobLog';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { clock } from './clock';
import { isBusy, MAX_INLINE_WAIT_S, type Failure, type Lookup } from './lookup';

const TRIP_AFTER = 3;
const BUSY_TRIP_AFTER = 10;
const PAUSE_S = 15 * 60;
const LONGEST_PAUSE_S = 24 * 3600;
/** A long run notices the pause another job has set after this. */
const REREAD_EVERY_S = 60;

const nowS = () => Math.floor(clock.now() / 1000);
const time = (at: number) => `${new Date(at * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

export class ProviderGuard {
  /** Paused until then. null: it may be asked. */
  until: number | null = null;
  /** Why its key was refused. */
  private refused: string | null = null;
  private last: string | null = null;
  private inARow = 0;
  private busyInARow = 0;
  private failures = 0;
  private answers = 0;
  private skipped = 0;
  private storeErrors = 0;
  private readAt = 0;

  private constructor(readonly provider: string, readonly label: string, private readonly tag: string) {}

  static async load(provider: string, label: string, tag: string): Promise<ProviderGuard> {
    const guard = new ProviderGuard(provider, label, tag);
    await guard.read();
    return guard;
  }

  /** May it not be asked now? A pause that is about to end is waited out, unless `wait` is false. */
  async blocked(signal?: AbortSignal, wait = true): Promise<boolean> {
    if (this.refused !== null) return true;
    if (this.until === null && nowS() - this.readAt >= REREAD_EVERY_S) await this.read();
    if (this.until === null) return false;
    const left = this.until - clock.now() / 1000;
    if (left > 0 && (left > MAX_INLINE_WAIT_S || !wait)) return true;
    if (left > 0) {
      console.log(`${this.tag} ${this.label}: waiting ${Math.ceil(left)} s for its pause to end`);
      await clock.sleep(left * 1000, signal);
    }
    this.until = null;
    this.busyInARow = 0;
    return false;
  }

  /** Lookups that weren't made because of it. */
  skip(lookups = 1): void {
    this.skipped += lookups;
  }

  /**
   * Count a result. `wait`: false when this was the only lookup, and somebody waits for it. A short
   * Retry-After isn't slept through then, but stored for whoever asks next.
   */
  async record(result: Lookup<unknown>, signal?: AbortSignal, wait = true): Promise<void> {
    if (result.kind === 'retryable') {
      this.failures++;
      this.last = result.detail;
      const busy = isBusy(result);
      const down = busy ? ++this.busyInARow >= BUSY_TRIP_AFTER : ++this.inARow >= TRIP_AFTER;
      const { retryAfter } = result;
      if (down || (retryAfter ?? 0) > MAX_INLINE_WAIT_S) await this.pause(result, PAUSE_S);
      else if (retryAfter && !wait) await this.pause(result, 0);
      else if (retryAfter) await clock.sleep(retryAfter * 1000, signal); // it holds for the next lookup, too
      return;
    }
    this.inARow = this.busyInARow = 0;
    if (result.kind !== 'config_error') return void this.answers++;
    this.failures++;
    this.last = result.detail;
    // Another 4xx is about this one request: the rest go on
    if (result.status !== 401 && result.status !== 403) return void this.answers++;
    if (this.refused !== null) return;
    this.refused = result.detail;
    console.error(`${this.tag} ${this.label}: ${result.detail}. Check its API key; it isn't asked any more in this run`);
  }

  /**
   * Was it left alone, or did it answer nothing at all? Then there is work left for another run soon.
   * Single lookups that failed among others are no reason for one: the next run asks about them too.
   */
  get down(): boolean {
    return this.refused !== null || this.skipped > 0 || this.storeErrors > 0 || (this.failures > 0 && (this.until !== null || this.answers === 0));
  }

  /** Is it left alone only because its quota is used up? Nothing is broken then, and nothing helps but to wait. */
  get outOfQuota(): boolean {
    return this.refused === null && this.storeErrors === 0 && this.until !== null && /quota/.test(this.last ?? '');
  }

  /** What went wrong with it in this run, in one line. */
  problem(): string | null {
    const what = [
      this.failures && `${this.failures} call(s) failed`,
      this.skipped && `${this.skipped} lookup(s) skipped`,
      this.storeErrors && 'its pause could not be read or stored',
    ].filter(Boolean).join(', ');
    if (!what) return null;
    const why = this.until !== null ? `paused until ${time(this.until)}: ${this.last}`
      : this.refused !== null ? `key refused: ${this.refused}` : this.last && `last: ${this.last}`;
    return `${this.label}: ${what}${why ? ` (${why})` : ''}`;
  }

  private async read(): Promise<void> {
    this.readAt = nowS();
    try {
      const row = await prisma.providerCooldown.findUnique({ where: { provider: this.provider } });
      if (!row || row.nextAttemptAt <= nowS()) return;
      this.until = row.nextAttemptAt;
      this.last = row.reason;
      console.warn(`${this.tag} ${this.label} is paused until ${time(this.until)} (${row.reason}); its lookups wait for a later run`);
    } catch (e) {
      this.storeErrors++;
      console.error(`${this.tag} Could not read the pause of ${this.label}:`, e);
    }
  }

  private async pause(failure: Failure, atLeast: number): Promise<void> {
    const seconds = Math.min(LONGEST_PAUSE_S, Math.max(atLeast, Math.ceil(failure.retryAfter ?? 0)));
    const until = (this.until = nowS() + seconds);
    const inARow = isBusy(failure) ? this.busyInARow : this.inARow;
    const reason = (this.last = Array.from(redact(`${inARow} failure(s) in a row, last: ${failure.detail}`)).slice(0, 255).join(''));
    console.warn(`${this.tag} ${this.label}: ${reason}; paused until ${time(until)}`);
    try {
      // Never shorter than what another job has stored
      await retryWrite(() => prisma.$executeRaw`
        INSERT INTO ProviderCooldown (provider, nextAttemptAt, reason, updatedAt) VALUES (${this.provider}, ${until}, ${reason}, ${nowS()})
        ON DUPLICATE KEY UPDATE nextAttemptAt = GREATEST(nextAttemptAt, VALUES(nextAttemptAt)), reason = VALUES(reason), updatedAt = VALUES(updatedAt)`);
    } catch (e) {
      this.storeErrors++;
      console.error(`${this.tag} Could not store the pause of ${this.label}, other jobs won't see it:`, e);
    }
  }
}
