/**
 * A stand-in for Telegram's bot API: what lib/telegram.ts calls, and no more. The database test
 * starts it itself; the UI tests run it as a server next to the app (playwright.config.ts):
 *
 *   npx tsx tests/fake-telegram.ts 3120
 *
 * POST /say {chat, text, at?}  a person writes to the bot
 * GET  /sent?chat=<id>    what the bot wrote to them
 */
import { createServer, type Server } from 'node:http';

export const FAKE_TOKEN = '1:fake';

interface Chat {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
}
type Reply = { status: number; description: string; retry_after?: number };

export class FakeTelegram {
  sent: { chat_id: string; text: string; parse_mode?: string }[] = [];
  /** How the next messages to this chat are answered, one each; then they arrive. */
  answers = new Map<string, Reply[]>();
  calls: string[] = [];
  private updates: { update_id: number; message: object }[] = [];
  private nextId = 500;
  private server: Server;

  constructor() {
    this.server = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const url = new URL(req.url ?? '/', 'http://x');
      const { status, body } = this.answer(url, raw ? JSON.parse(raw) : {});
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    });
  }

  listen(port = 0): Promise<string> {
    return new Promise((resolve) => this.server.listen(port, 'localhost', () => resolve(`http://localhost:${(this.server.address() as { port: number }).port}`)));
  }
  close = () => this.server.close();

  /** `at`: when they wrote it; the bot may read it later. */
  say(chat: Chat, text: string, { type = 'private', at = Math.floor(Date.now() / 1000) } = {}) {
    this.updates.push({ update_id: this.nextId++, message: { date: at, text, chat: { type, ...chat } } });
  }
  unread = () => this.updates.length;

  private answer(url: URL, body: Record<string, any>): { status: number; body: unknown } {
    const ok = (result: unknown) => ({ status: 200, body: { ok: true, result } });
    const no = (r: Reply) => ({ status: r.status, body: { ok: false, error_code: r.status, description: r.description, ...(r.retry_after && { parameters: { retry_after: r.retry_after } }) } });
    if (url.pathname === '/say') return this.say(body.chat, body.text, { at: body.at }), ok(true);
    if (url.pathname === '/sent') return ok(this.sent.filter((m) => m.chat_id === url.searchParams.get('chat')));
    if (url.pathname === '/') return ok('ready');
    const [, token, method] = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname) ?? [];
    if (token !== FAKE_TOKEN) return no({ status: 401, description: 'Unauthorized' });
    this.calls.push(method);
    if (method === 'getMe') return ok({ id: 1, is_bot: true, username: 'concerts_test_bot' });
    if (method === 'getUpdates') {
      if (body.offset !== undefined) this.updates = this.updates.filter((u) => u.update_id >= body.offset);
      return ok(this.updates.slice(0, 100));
    }
    if (method === 'sendMessage') {
      const answer = this.answers.get(body.chat_id)?.shift();
      if (answer) return no(answer);
      this.sent.push(body as (typeof this.sent)[number]);
      return ok({ message_id: this.sent.length });
    }
    return no({ status: 404, description: 'Not Found: method not found' });
  }
}

if (process.argv[1]?.endsWith('fake-telegram.ts')) {
  void new FakeTelegram().listen(Number(process.argv[2])).then((at) => console.log(`fake Telegram at ${at}`));
}
