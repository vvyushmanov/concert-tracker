/**
 * When a flight source may be asked (#39): pauses after failures, kept in
 * ProviderCooldown as the metadata job does (lib/providers/guard.ts),
 * and how much of the paid one is used. Server only.
 */
import { prisma } from '@/lib/prisma';
import { utcDayStart } from '@/lib/concertDates';
import { retryWrite } from '@/lib/retryWrite';
import type { Answer, Source } from './sources';

/** What Ignav gives for nothing, once and not every month. Then it answers 402 until somebody pays. */
export const FREE_ONCE = 1000;
/** A normal month takes 30 to 60, and a saved trip some 10 until it begins. */
export const PAID_PER_DAY = 40;
/** Of these, for the flights of saved trips (#220): many trips must not keep the concerts waiting. */
export const PAID_FOR_TRIPS = 15;
export const PAID_PER_MONTH = 300;
/** Beside those: what somebody who chooses a flight asks for (#357). The jobs mustn't wait for that, nor it for them. */
export const BY_HAND_PER_DAY = 30;
export const BY_HAND_PER_MONTH = 300;
/** And for the prices of the days around a trip (#392), which every plan that is opened asks for by itself. */
export const DAYS_PER_DAY = 20;
export const DAYS_PER_MONTH = 200;

const MINUTE = 60;
const TRIP_AFTER = 3;
const FAILURE_PAUSE = 15 * MINUTE;
const LONGEST_PAUSE = 24 * 60 * MINUTE;
/** Wrong key: an hour. No requests left (402): a day. A changed key ends either at once. */
const REFUSED_PAUSE = (status: number) => (status === 402 ? LONGEST_PAUSE : 60 * MINUTE);

/** How the stored reason of such a pause begins. */
const REFUSED = 'refused: ';

const now = () => Math.floor(Date.now() / 1000);

/** setlist.fm's (lib/setlists/) and Transitous' (lib/trips/rideTimes.ts) are kept the same way. */
type Provider = Source | 'setlistfm' | 'transitous';
const TAG: Partial<Record<Provider, string>> = { setlistfm: '[setlists]', transitous: '[trips]' };

/** One source during one run: stops asking after a refusal, a long wait, or three failures in a row. */
export class Guard {
  until = 0;
  /** Why it is paused. */
  reason = '';
  /** The source said no to the key, and nothing has gone through since. */
  refused = false;
  /** In a row. A run starts with none, unless it goes on with those of the one before. */
  failures = 0;

  private constructor(readonly source: Provider) {}

  static async load(source: Provider): Promise<Guard> {
    const guard = new Guard(source);
    const row = await prisma.providerCooldown.findUnique({ where: { provider: source } });
    guard.until = row?.nextAttemptAt ?? 0;
    guard.reason = row?.reason ?? '';
    guard.refused = guard.reason.startsWith(REFUSED);
    return guard;
  }

  get paused(): boolean {
    return this.until > now();
  }

  async record(answer: Answer<unknown>): Promise<void> {
    if (answer.kind === 'ok') {
      this.failures = 0;
      // During the pause it answers a request sent before the refusal.
      if (!this.refused || this.paused) return;
      this.refused = false;
      return endPause(this.source);
    }
    if (answer.kind === 'refused') {
      this.refused = true;
      return this.pause(REFUSED_PAUSE(answer.status), `${REFUSED}${answer.detail}`);
    }
    this.failures++;
    if (answer.afterSeconds || this.failures >= TRIP_AFTER) {
      await this.pause(Math.min(Math.max(answer.afterSeconds ?? FAILURE_PAUSE, MINUTE), LONGEST_PAUSE), answer.detail);
    }
  }

  private async pause(seconds: number, reason: string): Promise<void> {
    const until = now() + seconds;
    // Requests already on the way when the first one failed: one pause, one line in the log.
    if (this.paused && this.until >= until - MINUTE) return;
    this.until = until;
    this.reason = reason;
    const data = { nextAttemptAt: until, reason: reason.slice(0, 255), updatedAt: now() };
    await retryWrite(() => prisma.providerCooldown.upsert({ where: { provider: this.source }, update: data, create: { provider: this.source, ...data } }));
    console.warn(`${TAG[this.source] ?? '[job=flights]'} ${this.source}: ${reason}; paused until ${new Date(until * 1000).toISOString()}`);
  }
}

/** After a new key: ask again at once. */
export async function endPause(source: Provider): Promise<void> {
  await retryWrite(() => prisma.providerCooldown.deleteMany({ where: { provider: source } }));
}

/** Counted once more under this, those for saved trips. */
const FOR_TRIPS = 'ignav-trips';
const BY_HAND = 'ignav-by-hand';
const FOR_DAYS = 'ignav-days';

export const paidRequests = (forTrips = false): Promise<{ today: number; month: number }> => used(forTrips ? FOR_TRIPS : 'ignav');
export const requestsByHand = () => used(BY_HAND);
export const requestsForDays = () => used(FOR_DAYS);
/** All there ever were from this database. Ignav counts only those it answered, so it is a few less there. */
export const requestsEver = async (): Promise<number> =>
  (await prisma.providerUsage.aggregate({ where: { provider: { in: ['ignav', BY_HAND, FOR_DAYS] } }, _sum: { requests: true } }))._sum.requests ?? 0;
async function used(provider: string): Promise<{ today: number; month: number }> {
  const today = utcDayStart(now());
  const rows = await prisma.providerUsage.findMany({ where: { provider, day: { gt: today - 30 * 86_400 } } });
  return { today: rows.find((r) => r.day === today)?.requests ?? 0, month: rows.reduce((sum, r) => sum + r.requests, 0) };
}

/** Counted before the request is sent: one that fails or is never answered may still be billed. */
export const countPaidRequest = (forTrips = false): Promise<void> => count(forTrips ? ['ignav', FOR_TRIPS] : ['ignav']);
export const countByHand = (): Promise<void> => count([BY_HAND]);
export const countForDays = (): Promise<void> => count([FOR_DAYS]);
async function count(providers: string[]): Promise<void> {
  for (const provider of providers) {
    const key = { provider, day: utcDayStart(now()) };
    await retryWrite(() => prisma.providerUsage.upsert({ where: { provider_day: key }, update: { requests: { increment: 1 } }, create: { ...key, requests: 1 } }));
  }
}
