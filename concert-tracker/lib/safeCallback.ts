const PROBE = 'http://same-site.invalid';

/**
 * Where to go after sign-in: a path on this site, never another host. The
 * WHATWG URL parser reads it the way the browser will (it drops tabs and
 * newlines, treats `\` as `/`), so `//evil`, `/\evil` and `/\t/evil` all
 * resolve off-site and give `/`. Returns the parsed path, query and hash.
 */
export function safeCallbackUrl(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/')) return '/';
  let url: URL;
  try {
    url = new URL(raw, PROBE);
  } catch {
    return '/';
  }
  if (url.origin !== PROBE) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}
