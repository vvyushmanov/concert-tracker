/**
 * The search through the Claude API (#344): one question is up to five requests, in which Claude searches the web and
 * opens pages itself. What they are is in question.ts, with its version.
 *
 * The key is a global setting and is handed over here, with the address: no key, token or address of an ANTHROPIC_*
 * variable counts. The SDK's own retries are off, because a request that got no answer may be on the bill all the
 * same; only what was turned away before it began is asked again here.
 */
import Anthropic from '@anthropic-ai/sdk';
import { cut } from '@/lib/cut';
import { clock } from '@/lib/providers/clock';
import { parseRetryAfter } from '@/lib/providers/lookup';
import { DOLLAR, type Answer, type Bill, type Engine, type Failure } from './engine';
import { LIMITS, MODEL, readAnswer, SCHEMA, SYSTEM, textOf } from './question';

/** Dollars for a million tokens are millionths of a dollar for one. https://platform.claude.com/docs/en/about-claude/pricing */
const PRICE = { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5, search: 0.01 * DOLLAR };
/** A request with a longer prompt costs five times as much. */
const LONG_PROMPT = { over: 100_000, times: 5 };
/** The dearest of the trials' 130 questions was 0.21 dollars, with the limits of now 0.08. */
export const HIGHEST = 0.3 * DOLLAR;

/** For a question with all its requests and pauses. The trials' took a minute at most. */
export const TIMEOUT = { ms: 10 * 60_000 };
const REQUESTS = 5;
/** Turned away before it began: 429 and 529. */
const TRIES = 4;
const LONGEST_WAIT_S = 60;

const nothing = (): Bill => ({ price: 0, guessed: false, inputTokens: 0, cacheWrites: 0, cacheReads: 0, outputTokens: 0, searches: 0, fetches: 0 });

/**
 * What a request cost. `usage` is the sum over all steps Claude made in it, and the higher price goes by the length of
 * the prompt: with a sum of more than 100,000 tokens it is counted, though no single step may have been that long.
 */
export function add(bill: Bill, usage: Anthropic.Usage): Bill {
  const [input, writes, reads] = [usage.input_tokens, usage.cache_creation_input_tokens ?? 0, usage.cache_read_input_tokens ?? 0];
  const { web_search_requests: searches = 0, web_fetch_requests: fetches = 0 } = usage.server_tool_use ?? {};
  const long = input + writes + reads > LONG_PROMPT.over;
  const tokens = input * PRICE.input + writes * PRICE.cacheWrite + reads * PRICE.cacheRead + usage.output_tokens * PRICE.output;
  return {
    price: bill.price + Math.ceil(tokens * (long ? LONG_PROMPT.times : 1) + searches * PRICE.search),
    guessed: bill.guessed || long,
    inputTokens: bill.inputTokens + input,
    cacheWrites: bill.cacheWrites + writes,
    cacheReads: bill.cacheReads + reads,
    outputTokens: bill.outputTokens + usage.output_tokens,
    searches: bill.searches + searches,
    fetches: bill.fetches + fetches,
  };
}

/** What an answer that isn't a whole one is. Else null. */
function wrongEnd(reason: Anthropic.StopReason | null): Failure | null {
  switch (reason) {
    case 'end_turn': return null;
    case 'pause_turn': return 'paused';
    case 'refusal': return 'refused';
    case 'max_tokens': case 'model_context_window_exceeded': return 'cut off';
    default: return 'broken';
  }
}

export function claude(apiKey: string, baseURL = 'https://api.anthropic.com'): Engine {
  const client = new Anthropic({ apiKey, authToken: null, baseURL, maxRetries: 0, timeout: TIMEOUT.ms, logLevel: 'off', openTelemetry: false });
  const clean = (text: string) => cut(text.replaceAll(apiKey, '***'), 500);

  /** Again only after an answer that says it never began. */
  async function send(body: Anthropic.MessageCreateParamsNonStreaming, signal?: AbortSignal): Promise<Anthropic.Message> {
    for (let attempt = 1; ; attempt++) {
      try {
        const message = await client.messages.create(body, { signal });
        if (!message?.usage || !Array.isArray(message.content)) throw new Error('the reply is no message');
        return message;
      } catch (e) {
        const status = e instanceof Anthropic.APIError ? e.status : undefined;
        if ((status !== 429 && status !== 529) || attempt === TRIES) throw e;
        const wait = parseRetryAfter((e as InstanceType<typeof Anthropic.APIError>).headers?.get('retry-after') ?? null) ?? (status === 529 ? 2 ** attempt : null);
        if (wait === null || wait > LONGEST_WAIT_S) throw e; // the account's own ceiling says no time
        await clock.sleep(wait * 1000, signal);
      }
    }
  }

  return {
    name: 'claude', model: MODEL, highestPrice: HIGHEST,
    async ask(question, { leftOut, signal: stop }): Promise<Answer> {
      const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT.ms), ...(stop ? [stop] : [])]);
      const limits = { allowed_callers: ['direct' as const], blocked_domains: leftOut };
      const messages: Anthropic.MessageParam[] = [{ role: 'user', content: textOf(question) }];
      let bill = nothing();
      let container: string | undefined;
      const texts: string[] = [];
      const failed = (failure: Failure, detail: string, more: { after?: number } = {}): Answer => ({ kind: 'failed', failure, detail: clean(detail), text: texts.at(-1), bill, ...more });

      for (let request = 1; ; request++) {
        let message: Anthropic.Message;
        try {
          message = await send({
            model: MODEL,
            max_tokens: LIMITS.tokensOfTheAnswer,
            system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
            messages,
            tools: [
              { type: 'web_search_20260318', name: 'web_search', max_uses: LIMITS.searches, ...limits },
              { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: LIMITS.pages, max_content_tokens: LIMITS.tokensOfAPage, ...limits },
            ],
            output_config: { effort: LIMITS.effort, format: { type: 'json_schema', schema: SCHEMA } },
            ...(container && { container }),
          }, signal);
        } catch (e) {
          stop?.throwIfAborted();
          const status = e instanceof Anthropic.APIError ? e.status : undefined;
          if (e instanceof Anthropic.APIError && status !== undefined && status !== 504) { // answered: what is turned away isn't billed
            const after = parseRetryAfter(e.headers?.get('retry-after') ?? null) ?? undefined;
            return failed(status === 429 || status >= 500 ? 'busy' : status === 401 || status === 403 ? 'key' : 'config', `HTTP ${status}: ${e.message}`, { after });
          }
          bill = { ...bill, price: Math.max(bill.price, HIGHEST), guessed: true };
          return failed('lost', e instanceof Error ? e.message : String(e));
        }
        bill = add(bill, message.usage);
        const said = message.content.filter((block) => block.type === 'text').at(-1)?.text;
        if (said !== undefined) texts.push(said);
        const wrong = wrongEnd(message.stop_reason);
        // The limits of the tools count for each request: another one could cost as much as all before it
        if (wrong === 'paused' && request < REQUESTS && bill.price < HIGHEST / 2) {
          messages.push({ role: 'assistant', content: message.content });
          container = message.container?.id ?? container;
          continue;
        }
        if (wrong) return failed(wrong, `it stopped with ${message.stop_reason}`);
        const named = readAnswer(said ?? '');
        return named && said !== undefined ? { kind: 'answered', named, text: said, bill } : failed('broken', 'no list of concerts');
      }
    },
  };
}
