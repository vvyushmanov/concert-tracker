const PROBE = 'http://same-site.invalid';

/**
 * Where to go after sign-in: a path on this site, never another host. The
 * WHATWG URL parser reads it the way the browser will (it drops tabs and
 * newlines, treats `\` as `/`), so `//evil`, `/\evil` and `/\t/evil` all
 * resolve off-site and give `/`, and so does a path that normalizes to
 * `//`. Returns the parsed path, query and hash.
 */
export function safeCallbackUrl(raw: unknown): string {
  // Next gives an array for a repeated ?callbackUrl=: not a path.
  if (typeof raw !== 'string' || !raw.startsWith('/')) return '/';
  let url: URL;
  try {
    url = new URL(raw, PROBE);
  } catch {
    return '/';
  }
  // `/a/..//evil` is same-site but normalizes to `//evil`, which a redirect
  // would read as another host.
  if (url.origin !== PROBE || url.pathname.startsWith('//')) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}
