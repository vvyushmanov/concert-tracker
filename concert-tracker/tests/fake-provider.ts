/**
 * Providers for the tests of lib/providers: `answer` takes the place of fetch(), and time passes
 * only when the code under test waits.
 */
import { clock } from '@/lib/providers/clock';

export type Answer = { status?: number; json?: unknown; text?: string; headers?: Record<string, string> } | 'unreachable' | 'silence';

export class FakeProvider {
  asked: { url: URL; headers: Headers; at: number }[] = [];
  /** What was waited for, in seconds. */
  waits: number[] = [];
  now = Math.floor(Date.now() / 1000) * 1000;
  answer: (url: URL) => Answer | Promise<Answer> = () => 'unreachable';

  constructor() {
    clock.now = () => this.now;
    clock.sleep = async (ms, signal) => {
      signal?.throwIfAborted();
      this.waits.push(ms / 1000);
      this.now += ms;
    };
    globalThis.fetch = async (input, init) => {
      const { signal } = init ?? {};
      signal?.throwIfAborted();
      const url = new URL(String(input));
      this.asked.push({ url, headers: new Headers(init?.headers), at: this.now });
      const answer = await this.answer(url);
      signal?.throwIfAborted();
      if (answer === 'unreachable') throw new TypeError('fetch failed');
      if (answer === 'silence') return new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
      return new Response(answer.text ?? JSON.stringify(answer.json), { status: answer.status ?? 200, headers: answer.headers });
    };
  }

  /** These one after another, the last one for good. */
  answers(...all: Answer[]): this {
    this.answer = () => (all.length > 1 ? all.shift()! : all[0]);
    this.asked = [];
    this.waits = [];
    this.now += 3_600_000; // nobody's turn is booked any more
    return this;
  }
}
