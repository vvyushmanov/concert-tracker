/**
 * One result type for every question to an outside provider (MusicBrainz, Nominatim, ...).
 *
 * The rule it exists for: a provider that did not answer is not a provider that said "nothing".
 * Only `not_found` may be stored as "looked up, there is none"; a failure leaves what is stored
 * as it was, and the job says that it isn't done.
 */
import { clock } from './clock';

export interface Failure {
  /** `retryable`: 429, 5xx, timeout, no connection, a reply one can't read. `config_error`: our key, or our request, is wrong. */
  kind: 'retryable' | 'config_error';
  detail: string;
  status?: number;
  /** Seconds, from its Retry-After. */
  retryAfter?: number;
}
export type Lookup<T> = { kind: 'found'; value: T } | { kind: 'not_found'; detail: string } | Failure;

export const found = <T>(value: T): Lookup<T> => ({ kind: 'found', value });
export const notFound = (detail: string): Lookup<never> => ({ kind: 'not_found', detail });
// Only these two of `why`: it may be another Failure, with a kind and a detail of its own
export const retryable = (detail: string, why: Pick<Failure, 'status' | 'retryAfter'> = {}): Failure =>
  ({ kind: 'retryable', detail, status: why.status, retryAfter: why.retryAfter });
export const failed = <T>(r: Lookup<T>): r is Failure => r.kind === 'retryable' || r.kind === 'config_error';

/** A Retry-After longer than this is not waited out: the provider is paused, and a later run goes on. */
export const MAX_INLINE_WAIT_S = 30;
/** While a person waits: a longer one is the ProviderGuard's to keep, before the person's patience ends and nobody heard of it. */
const MAX_WAIT_FOR_A_PERSON_S = 5;

/**
 * The provider is up but turned this request away: a 503 that says to come back in a moment.
 * MusicBrainz sheds load like that at random, whoever asks, so a run of them is no outage (#157).
 */
export const isBusy = (r: Lookup<unknown>): boolean =>
  r.kind === 'retryable' && r.status === 503 && r.retryAfter !== undefined && r.retryAfter <= MAX_INLINE_WAIT_S;

/** What a Retry-After header asks for, in seconds: it is a number of them, or a date. */
export function parseRetryAfter(value: string | null, nowMs = clock.now()): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - nowMs) / 1000);
}

/** The result an HTTP status means. Null for a 2xx: its body has the answer. */
function readStatus(status: number, retryAfter?: number): Failure | null {
  if (status >= 200 && status < 300) return null;
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    const what = status === 429 ? 'rate limited' : status >= 500 ? 'server error' : 'timeout';
    return retryable(`HTTP ${status} (${what})`, { status, ...(retryAfter !== undefined && { retryAfter }) });
  }
  return { kind: 'config_error', detail: `HTTP ${status}`, status };
}

/** Names the application, as the providers ask, and never a person or an account (#91). In English: Nominatim answers in the local language otherwise. */
const HEADERS = { 'User-Agent': 'ConcertTracker/1.0', 'Accept-Language': 'en', Accept: 'application/json' };

/** On whose behalf a provider is asked. */
export interface Asker {
  /** What its lines carry in the server log (jobTag). */
  tag: string;
  /** Of the job. It ends a request on its way and a pause, and what asks throws then: nobody wants the answer. */
  signal?: AbortSignal;
  /** A person waits for it: one that is only busy is asked again as soon as it allows, until `signal` ends it. */
  isWaitedFor?: boolean;
}

interface AskOptions<T> {
  signal?: AbortSignal;
  init?: RequestInit;
  /** What a status other than 2xx means, if this provider says more about it in its body. undefined: that was no JSON. `plain`: what it means else. */
  explain?: (status: number, body: any, plain: Failure) => Lookup<T> | null;
}

/** A JSON object: not a list, and not null. */
export const isObject = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);

function parse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Ask once. `read` makes the answer out of the JSON, and throws when it isn't what was expected. */
export async function ask<T>(url: URL, timeoutS: number, read: (body: any) => Lookup<T>, { signal, init, explain }: AskOptions<T> = {}): Promise<Lookup<T>> {
  const timeout = AbortSignal.timeout(timeoutS * 1000);
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, { ...init, headers: { ...HEADERS, ...init?.headers }, cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    text = await response.text();
  } catch {
    signal?.throwIfAborted();
    return retryable(timeout.aborted ? 'timeout' : 'connection error');
  }
  const { status } = response;
  const bad = readStatus(status, parseRetryAfter(response.headers.get('Retry-After')));
  if (bad) return explain?.(status, parse(text), bad) ?? bad;
  try {
    return read(JSON.parse(text));
  } catch (e) {
    return retryable(`malformed reply: ${e instanceof Error ? e.message : e}`, { status });
  }
}

const LONGEST_BUSY_WAIT_S = 4;

/**
 * Ask up to `attempts` times, while the result is `retryable`: 1 s, 2 s, 4 s apart, or as the
 * provider says. One that wants to be left alone for longer than MAX_INLINE_WAIT_S isn't asked
 * again: its ProviderGuard makes a pause of it. `whenBusy`: how often one that is only busy
 * (isBusy) is asked. Those and the other failures don't use up each other's attempts.
 */
export async function askAgain<T>(
  call: () => Promise<Lookup<T>>,
  what: string,
  { tag, signal, isWaitedFor }: Asker,
  { attempts = 3, whenBusy = attempts }: { attempts?: number; whenBusy?: number } = {},
): Promise<Lookup<T>> {
  let [busyTries, tries] = [0, 0];
  for (;;) {
    const result = await call();
    if (result.kind !== 'retryable' || (result.retryAfter ?? 0) > (isWaitedFor ? MAX_WAIT_FOR_A_PERSON_S : MAX_INLINE_WAIT_S)) return result;
    const busy = whenBusy > attempts && isBusy(result);
    const [tried, most] = busy ? [++busyTries, isWaitedFor ? Infinity : whenBusy] : [++tries, attempts];
    if (tried >= most) return result;
    const wait = Math.max(Math.min(2 ** (tried - 1), !busy ? Infinity : isWaitedFor ? 1 : LONGEST_BUSY_WAIT_S), result.retryAfter ?? 0);
    console.warn(`${tag} ${what}: ${result.detail}; try ${tried + 1}${most === Infinity ? '' : ` of ${most}`} in ${Math.ceil(wait)} s`);
    await clock.sleep(wait * 1000, signal);
  }
}
