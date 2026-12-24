/** What the server said to a change. */
export interface Answer {
  ok: boolean;
  status: number;
  body: any;
}

/**
 * A change of the user's trips, sent to the server. Null: no answer of its own came back, so nobody knows whether
 * it is saved.
 * `keepalive`: a change arrives also when the user closes the tab right after it. Browsers refuse that for a long text.
 */
export async function send(path: string, method: 'POST' | 'PATCH' | 'DELETE', content: object = {}): Promise<Answer | null> {
  const text = JSON.stringify(content);
  try {
    const res = await fetch(`/api/trips${path}`, { method, keepalive: text.length < 15_000, headers: { 'Content-Type': 'application/json' }, body: text });
    return { ok: res.ok, status: res.status, body: await res.json() };
  } catch {
    return null;
  }
}
