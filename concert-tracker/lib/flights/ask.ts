/** How one run of the job asks the two flight sources (#39): each route of the free one once, and the paid one within its limits. Server only. */
import { countPaidRequest, PAID_FOR_TRIPS, PAID_PER_DAY, PAID_PER_MONTH, paidRequests, type Guard } from './limits';
import { bestPerDays, type Offer } from './offers';
import { aviasalesMonth, type Answer } from './sources';

/** Aviasales takes 600 requests a minute. */
const SPACING_MS = 125;
/** Before a paid search is tried a second time. */
const RETRY_WAIT_MS = 2_000;

/** What others found lately for a route, by month ("2027-01"). Concerts and trips of one month share the routes to their airports. */
export class MonthRoutes {
  private asked = new Map<string, Promise<Answer<Offer[]>>>();
  private slot = Date.now();

  constructor(private token: string, readonly guard: Guard) {}

  get requests(): number {
    return this.asked.size;
  }

  find(from: string, to: string, out: string, back: string): Promise<Answer<Offer[]>> {
    const id = [from, to, out, back].join(' ');
    let answer = this.asked.get(id);
    if (!answer) this.asked.set(id, (answer = this.ask(from, to, out, back)));
    return answer;
  }

  private async ask(from: string, to: string, out: string, back: string): Promise<Answer<Offer[]>> {
    this.slot = Math.max(this.slot + SPACING_MS, Date.now());
    await new Promise((r) => setTimeout(r, this.slot - Date.now()));
    if (this.guard.paused) return { kind: 'retry', detail: 'paused' };
    const result = await aviasalesMonth(this.token, from, to, out, back);
    await this.guard.record(result);
    return result.kind === 'ok' ? { kind: 'ok', value: bestPerDays(result.value) } : result;
  }
}

export class Paid {
  requests = 0;
  /** Why it asks no more today. */
  limit = '';

  constructor(readonly key: string, readonly guard: Guard) {}

  /** Is there room for so many requests? */
  async room(requests: number, forTrips = false): Promise<boolean> {
    if (forTrips && (await paidRequests(true)).today + requests > PAID_FOR_TRIPS) return false;
    const used = await paidRequests();
    if (used.today + requests <= PAID_PER_DAY && used.month + requests <= PAID_PER_MONTH) return true;
    const limit = `enough for now, ${used.today} request(s) today and ${used.month} in 30 days; the rest waits`;
    if (!this.limit) console.warn(`[job=flights] ignav: ${limit}`);
    this.limit = limit;
    return false;
  }

  /** At most two requests. */
  async ask<T>(send: (key: string) => Promise<Answer<T>>, forTrips = false): Promise<Answer<T>> {
    for (let attempt = 1; ; attempt++) {
      await countPaidRequest(forTrips);
      this.requests++;
      const answer = await send(this.key);
      if (answer.kind !== 'retry' || answer.afterSeconds || attempt === 2) {
        await this.guard.record(answer);
        return answer;
      }
      await new Promise((r) => setTimeout(r, RETRY_WAIT_MS));
    }
  }
}
