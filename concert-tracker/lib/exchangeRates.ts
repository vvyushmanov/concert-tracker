/**
 * What a euro is in other currencies (#391): the rates of central banks, as Frankfurter (frankfurter.dev, open
 * source, no key) collects them. The job exchange-rates asks once a day, for all of them in one request, and
 * nothing about a user is in it. Without an answer the last rates stay.
 *
 * Server only.
 */
import { CURRENCIES, type Rates } from '@/lib/currencies';
import { parseDayKey } from '@/lib/concertDates';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { ask, askAgain, failed, found, type Asker } from '@/lib/providers/lookup';
import { retryWrite } from '@/lib/retryWrite';

const SOURCE = 'https://api.frankfurter.dev/v2/rates?base=EUR';
const DEADLINE_S = 5 * 60;
/** Fewer than these: that isn't the list we know. */
const FEWEST = 20;

interface Rate {
  currency: string;
  perEuro: number;
  day: number;
}
/** Those of today's money: it has also gold, and coins that no hotel takes. Throws when it isn't what was expected. */
export function readRates(body: unknown): Rate[] {
  if (!Array.isArray(body)) throw new Error('no list of rates');
  const known = new Set(CURRENCIES);
  const rates = body.flatMap((r): Rate[] => {
    const day = typeof r?.date === 'string' ? parseDayKey(r.date) : null;
    return r?.base === 'EUR' && known.has(r.quote) && typeof r.rate === 'number' && r.rate > 0 && Number.isFinite(r.rate) && day !== null ? [{ currency: r.quote, perEuro: r.rate, day }] : [];
  });
  if (rates.length < FEWEST) throw new Error(`only ${rates.length} rates`);
  return rates;
}

export async function refreshRates(asker: Asker): Promise<RunResult> {
  const answer = await askAgain(() => ask(new URL(SOURCE), 30, (body) => found(readRates(body)), { signal: asker.signal }), 'exchange rates', asker);
  if (answer.kind !== 'found') return { outcome: 'FAILED', error: `the rates: ${failed(answer) ? answer.detail : 'none'}` };
  const rates = answer.value;
  asker.signal?.throwIfAborted();
  // One it has no more keeps its last rate: a price in it is still worth about that
  await retryWrite(() => prisma.$transaction(async (tx) => {
    await tx.exchangeRate.deleteMany({ where: { currency: { in: rates.map((r) => r.currency) } } });
    await tx.exchangeRate.createMany({ data: rates });
  }));
  return { outcome: 'DONE', summary: `${rates.length} currencies` };
}

/** Ask for them now. null: a run is at it already. */
export function runExchangeRates(): Promise<RunResult | null> {
  const tag = jobTag('exchange-rates');
  return runTask({ job: 'exchange-rates', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, (signal) => refreshRates({ tag, signal }));
}

export const getRates = async (): Promise<Rates> =>
  Object.fromEntries((await prisma.exchangeRate.findMany({ select: { currency: true, perEuro: true } })).map((r) => [r.currency, r.perEuro]));
