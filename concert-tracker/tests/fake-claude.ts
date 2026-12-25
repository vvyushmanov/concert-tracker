/**
 * The Claude API for the tests of the search (lib/concertSearch): it takes the place of fetch(), so nothing is ever
 * asked or paid. What it answers is made up, in the form the trials' answers had.
 */
import { FakeProvider, type Answer } from './fake-provider';

export interface MadeUp {
  /** What the answer names; a string: this text instead of JSON. */
  concerts?: object[] | string;
  stop?: string;
  usage?: object;
  content?: object[];
}
const JSON_TYPE = { 'content-type': 'application/json' };
const USAGE = { input_tokens: 554, cache_creation_input_tokens: 31632, cache_read_input_tokens: 3673, output_tokens: 12647, server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 } };
/** What a question with this usage costs, in millionths of a dollar. */
export const USUAL_PRICE = Math.ceil(554 * 0.1 + 31632 * 0.125 + 3673 * 0.01 + 12647 * 0.5 + 2 * 10_000);

export const message = ({ concerts = [], stop = 'end_turn', usage = USAGE, content }: MadeUp = {}): Answer => ({ headers: JSON_TYPE, json: {
  id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: stop, stop_sequence: null, usage,
  content: content ?? [
    { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'tour 2027' } },
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [{ type: 'web_search_result', url: 'https://band.example/tour', title: 'Tour', encrypted_content: 'x', page_age: null }] },
    { type: 'text', text: 'Let me put this together.' },
    { type: 'text', text: typeof concerts === 'string' ? concerts : JSON.stringify({ concerts }) },
  ],
} });
export const refusal = (status: number, text = 'no', headers?: Record<string, string>): Answer => ({ status, headers: { ...JSON_TYPE, ...headers }, json: { type: 'error', error: { type: 'some_error', message: text } } });

/** Remembers what was asked. */
export class FakeClaude extends FakeProvider {
  bodies: any[] = [];
  constructor() {
    super();
    const answer = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (String(input).startsWith('https://api.anthropic.com/')) this.bodies.push(JSON.parse(String(init?.body)));
      return answer(input, init);
    };
  }
}
