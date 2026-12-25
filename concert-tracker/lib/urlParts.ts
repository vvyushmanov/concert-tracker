/**
 * The parts of an address as they are written (Python's urlsplit reads them the same), which is
 * not what `new URL()` does: that repairs what it is given, and here a broken address has to
 * stay broken. Server only.
 */
import { isIP } from 'node:net';

export interface UrlParts {
  /** Lower case; empty when the address has none. */
  scheme: string;
  /** Between `//` and the path: user, host and port. */
  netloc: string;
  path: string;
}

/** Lower case; empty when there is none. */
export function hostOf({ netloc }: UrlParts): string {
  const host = netloc.slice(netloc.lastIndexOf('@') + 1);
  return (host.includes('[') ? host.slice(host.indexOf('[') + 1).split(']')[0] : host.split(':')[0]).toLowerCase();
}

/** null when it can't be taken apart: brackets that don't hold an IPv6 address, or a host that only looks like one. */
export function urlParts(url: string): UrlParts | null {
  let rest = url.replace(/^[\x00-\x20]+/, '').replace(/[\t\r\n]/g, '');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(rest)?.[1] ?? '';
  if (scheme) rest = rest.slice(scheme.length + 1);
  let netloc = '';
  if (rest.startsWith('//')) {
    netloc = /^[^/?#]*/.exec(rest.slice(2))![0];
    rest = rest.slice(2 + netloc.length);
  }
  const open = netloc.includes('[');
  if (open !== netloc.includes(']')) return null;
  if (open) {
    const inside = netloc.slice(netloc.indexOf('[') + 1).split(']')[0];
    if (isIP(inside) !== 6 && !/^v[a-f0-9]+\..+/i.test(inside)) return null;
  }
  // A character that normalizes into a separator would name another host than it shows
  const plain = netloc.replace(/[@:#?]/g, '');
  const normal = plain.normalize('NFKC');
  if (normal !== plain && /[/?#@:]/.test(normal)) return null;
  return { scheme: scheme.toLowerCase(), netloc, path: rest.split('#')[0].split('?')[0] };
}
