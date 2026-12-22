/**
 * The Telegram bot (#9): the few calls of its HTTP API this app makes. Only outbound: it asks
 * for messages when it needs one, Telegram never calls us. Server only.
 *
 * The token comes from the environment and nowhere else. A copy of the database (staging) must
 * not be able to write to anybody.
 */

export type TelegramAnswer<T> =
  | { kind: 'ok'; value: T }
  /** No answer this time: too many requests, an error on their side or ours, a timeout. */
  | { kind: 'retry'; detail: string; afterSeconds?: number }
  /** The user blocked the bot or deleted the account. */
  | { kind: 'gone'; detail: string }
  /** They don't take this message, today or tomorrow. */
  | { kind: 'refused'; detail: string };

const TIMEOUT_MS = 15_000;

const token = () => process.env.TELEGRAM_BOT_TOKEN?.trim() || null;
export const telegramAvailable = () => token() !== null;

export async function callTelegram<T>(method: string, body: Record<string, unknown> = {}): Promise<TelegramAnswer<T>> {
  const secret = token();
  if (!secret) return { kind: 'retry', detail: 'no TELEGRAM_BOT_TOKEN' };
  try {
    // TELEGRAM_API_URL: a server of one's own, or the tests'. The address has the token in it: never log it.
    const r = await fetch(`${process.env.TELEGRAM_API_URL || 'https://api.telegram.org'}/bot${secret}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const answer = (await r.json().catch(() => null)) as { ok?: boolean; result?: T; description?: unknown; parameters?: { retry_after?: unknown } } | null;
    if (r.ok && answer?.ok) return { kind: 'ok', value: answer.result as T };
    const said = typeof answer?.description === 'string' ? answer.description.slice(0, 200) : 'no description';
    const detail = `HTTP ${r.status} (${said})`;
    if (r.status === 403 || (r.status === 400 && /chat not found|user is deactivated/i.test(said))) return { kind: 'gone', detail };
    if (r.status === 400) return { kind: 'refused', detail };
    const wait = answer?.parameters?.retry_after;
    // 401 and 404 are a wrong token, 409 another program that asks with the same one: for us to put right.
    return { kind: 'retry', detail, afterSeconds: typeof wait === 'number' && wait > 0 ? Math.ceil(wait) : undefined };
  } catch (e) {
    return { kind: 'retry', detail: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'connection error' };
  }
}

/** `html`: Telegram's few tags (lib/telegramText.ts). One it can't read goes out as plain text. */
export async function sendTelegram(chatId: string, html: string): Promise<TelegramAnswer<unknown>> {
  const message = { chat_id: chatId, link_preview_options: { is_disabled: true } };
  const sent = await callTelegram('sendMessage', { ...message, text: html, parse_mode: 'HTML' });
  if (sent.kind !== 'refused') return sent;
  return callTelegram('sendMessage', { ...message, text: plainText(html) });
}

export const plainText = (html: string) =>
  html.replace(/<a href="([^"]*)">(.*?)<\/a>/g, '$2: $1').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

const g = globalThis as unknown as { __telegramBot?: { token: string; name: string } };

/** The bot's name, for the link that opens a chat with it. */
export async function botName(): Promise<string | null> {
  const secret = token();
  if (!secret) return null;
  if (g.__telegramBot?.token !== secret) {
    const me = await callTelegram<{ username?: string }>('getMe');
    if (me.kind !== 'ok' || !me.value?.username) {
      console.error(`[telegram] the bot doesn't answer: ${me.kind === 'ok' ? 'no name' : me.detail}`);
      return null;
    }
    g.__telegramBot = { token: secret, name: me.value.username };
  }
  return g.__telegramBot.name;
}
