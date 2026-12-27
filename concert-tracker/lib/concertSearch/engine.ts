/**
 * Whom the search can ask (#344): Claude today (claude.ts), another one perhaps later. An engine asks one question
 * and says what it cost, also when nothing came of it. It is never asked twice for one answer: a request that was
 * lost on the way may be on the bill.
 */
import type { Named, Question } from './question';

/** Money is counted in millionths of a dollar. */
export const DOLLAR = 1_000_000;

export interface Bill {
  price: number;
  /** Not certain: the price is the highest it can be. */
  guessed: boolean;
  inputTokens: number;
  cacheWrites: number;
  cacheReads: number;
  outputTokens: number;
  searches: number;
  fetches: number;
}

export type Failure =
  /** The answer was longer than allowed. */
  | 'cut off'
  | 'refused'
  /** It stopped for a pause again and again. */
  | 'paused'
  /** No JSON, or not of the form asked for. */
  | 'broken'
  /** Nothing came back in time, or the connection was lost. */
  | 'lost'
  /** Busy or down: asked later, it may work. */
  | 'busy'
  /** Whoever is asked next, the answer is the same: the key isn't good. */
  | 'key'
  /** The request itself, or an account without money: asked again, it fails again. */
  | 'config';

export type Answer =
  | { kind: 'answered'; named: Named[]; text: string; bill: Bill }
  | { kind: 'failed'; failure: Failure; detail: string; text?: string; bill: Bill; /** When it wants to be asked again, in seconds. */ after?: number };

export interface Engine {
  name: string;
  model: string;
  /** What one question can cost at most. It is booked before asking. */
  highestPrice: number;
  /** `leftOut`: sites it must not use. Throws only when `signal` says stop. */
  ask(question: Question, options: { leftOut: string[]; signal?: AbortSignal }): Promise<Answer>;
}
