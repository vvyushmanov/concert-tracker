/**
 * Opens a page somebody else named (#347): the search gives addresses, and what an address leads to isn't
 * known before. So it can't be used to reach anything inside our own network, and can't tie the process up:
 *
 *  - only http and https, on their usual ports, and only to public addresses. We look the name up ourselves
 *    and connect to exactly the address that was checked, so it can't change in between. Every redirect is
 *    checked again.
 *  - with a limit for the time, and for the size after unpacking.
 *
 * And it is polite: robots.txt is kept to (robots.ts), one page of a site at a time with a pause between
 * them, each page once a day at most. Who turns us away isn't asked again; no way around a bot check is tried.
 */
import { lookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { brotliCompressSync, brotliDecompressSync, constants, createBrotliDecompress, createGunzip } from 'node:zlib';
import type { Readable } from 'node:stream';
import { clock } from '@/lib/providers/clock';
import { parseRetryAfter } from '@/lib/providers/lookup';
import { type Robots, isAllowed, readRobots } from './robots';
import { isClosedSite, siteOf } from './sites';

export type Opened =
  /** `url`: where it was found in the end, after redirects. `on`: the day it was opened, YYYY-MM-DD. */
  | { kind: 'page'; url: string; on: string; html: string }
  /** `again`: it may work later. Else this page isn't for us, or is no page. */
  | { kind: 'unopened'; why: string; again: boolean };

const SIZE_LIMIT = 4 * 1024 * 1024;
const ROBOTS_SIZE_LIMIT = 512 * 1024;
const REDIRECTS = 5;
/** Between two requests to one site. */
const PAUSE_MS = 2_000;
/** A site that wants a longer pause than this isn't waited for: its page has to wait for another run. */
const LONGEST_PAUSE_MS = 30_000;
const DAY_MS = 86_400_000;
/** After a failure that may pass. */
const SOON_MS = 15 * 60_000;
const CACHE_BYTES = 24 * 1024 * 1024;

/** The tests replace it: a name that looks public leads to a server of their own. Everything else runs as it is. */
export const network = {
  addresses: async (host: string): Promise<string[]> => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address),
  to: (address: string, port: number, secure: boolean): { host: string; port: number; secure: boolean } => ({ host: address, port, secure }),
  /** For one request, from the look-up of the name to the last byte. */
  timeLimitMs: 20_000,
};

const notPublic = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) notPublic.addSubnet(net, bits, 'ipv4');
// Of IPv6 only 2000::/3 is public, and in it these aren't: they are for tests, or hold an IPv4 address
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) notPublic.addSubnet(net, bits, 'ipv6');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');

export function isPublic(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !notPublic.check(address, 'ipv4');
  return version === 6 && !address.includes('%') && global6.check(address, 'ipv6') && !notPublic.check(address, 'ipv6');
}

const no = (why: string, again = false): Opened & { kind: 'unopened' } => ({ kind: 'unopened', why, again });
class Refused extends Error {
  constructor(readonly why: string, readonly again = false) { super(why); }
}

/** The address, if it is one we would open. Without the part after #. */
function usable(raw: string): URL {
  if (raw.length > 2_000) throw new Refused('address too long');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Refused('no address'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Refused('neither http nor https');
  if (url.username || url.password) throw new Refused('an address with a password');
  if (url.port) throw new Refused('another port'); // the usual ones are left out by URL itself
  const host = url.hostname.replace(/\.$/, '');
  if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.')) throw new Refused('no name of a site');
  if (isClosedSite(host)) throw new Refused('closed site');
  url.hash = '';
  return url;
}

/** What can't be stopped itself: nobody waits for it any longer once `signal` says so. */
async function orStop<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  let stop!: () => void;
  const stopped = new Promise<never>((_, reject) => { stop = () => reject(signal.reason); });
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** The address of the site to connect to. Not one of them may be private: which one is taken would be a matter of luck. */
async function addressOf(host: string, signal: AbortSignal): Promise<string> {
  let all: string[];
  try {
    all = await orStop(network.addresses(host), signal);
  } catch (e) {
    if (signal.aborted) throw e;
    const { code } = e as NodeJS.ErrnoException;
    throw new Refused(code === 'ENOTFOUND' ? 'no such site' : 'name lookup failed', code !== 'ENOTFOUND');
  }
  if (!all.length) throw new Refused('no such site');
  if (!all.every(isPublic)) throw new Refused('not a public address');
  return all.find((a) => isIP(a) === 4) ?? all[0];
}

interface Answer { status: number; headers: http.IncomingHttpHeaders; body: Buffer }

function get(url: URL, address: string, limit: number, signal: AbortSignal, accept: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const to = network.to(address, secure ? 443 : 80, secure);
    const host = url.hostname.replace(/\.$/, '');
    const request = (to.secure ? https : http).request({
      host: to.host, port: to.port, path: url.pathname + url.search, method: 'GET', agent: false, signal, maxHeaderSize: 65_536,
      ...(to.secure && { servername: host }),
      headers: { Host: host, 'User-Agent': 'ConcertTracker/1.0', Accept: accept, 'Accept-Language': 'en, *;q=0.5', 'Accept-Encoding': 'gzip, br', Connection: 'close' },
    }, (response) => {
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('connection lost')));
      const { statusCode: status = 0, headers } = response;
      const end = (body: Buffer) => { resolve({ status, headers, body }); request.destroy(); };
      if (status < 200 || status >= 300) return end(Buffer.alloc(0)); // what an error says isn't read
      const packed = (headers['content-encoding'] ?? '').trim().toLowerCase();
      const unpack = packed === 'gzip' || packed === 'x-gzip' ? createGunzip({ finishFlush: constants.Z_SYNC_FLUSH }) : packed === 'br' ? createBrotliDecompress() : null;
      if (!unpack && packed && packed !== 'identity') { reject(new Refused('packed in a way we don\'t know')); request.destroy(); return; }
      const stream: Readable = unpack ? response.pipe(unpack) : response;
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) { reject(new Refused('too large')); request.destroy(); unpack?.destroy(); return; }
        chunks.push(chunk);
      });
      stream.on('end', () => end(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
    request.on('error', reject);
    request.end();
  });
}

/** The page's own letters: what the header says, else what the page says of itself, else UTF-8. */
export function decode(body: Buffer, contentType = ''): string {
  const head = body.subarray(0, 2048).toString('latin1');
  const said = /charset\s*=\s*["']?\s*([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1] ?? /<\?xml[^>]+encoding\s*=\s*["']([\w-]+)/i.exec(head)?.[1];
  const bom = body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf;
  if (said && !bom) {
    try { return new TextDecoder(said).decode(body); } catch { /* a name nobody knows: most such pages are UTF-8 */ }
  }
  return new TextDecoder().decode(body);
}

// ---- one site at a time

interface Site { queue: Promise<unknown>; next: number; robots: Map<string, { until: number; rules: Promise<Robots | null> }> }
/** A page that is being opened, and how many wait for it: when nobody does any longer, it is stopped. */
interface OnTheWay { opened: Promise<Opened>; waiting: number; stop: AbortController }
interface Kept { until: number; url: string; on: string; html?: Buffer; failure?: Opened & { kind: 'unopened' } }
/** On globalThis: routes and jobs are separate bundles, and a site counts them as one. */
interface State { sites: Map<string, Site>; pages: Map<string, Kept>; bytes: number; onTheWay: Map<string, OnTheWay> }
const state = ((globalThis as { __pageCheck?: State }).__pageCheck ??= { sites: new Map(), pages: new Map(), bytes: 0, onTheWay: new Map() });

export function forgetPages(): void {
  state.sites.clear();
  state.pages.clear();
  state.bytes = 0;
  state.onTheWay.clear();
}

function keep(key: string, kept: Kept): void {
  const old = state.pages.get(key);
  if (old) { state.bytes -= old.html?.length ?? 0; state.pages.delete(key); }
  state.pages.set(key, kept);
  state.bytes += kept.html?.length ?? 0;
  for (const [first, { html }] of state.pages) { // the oldest go first
    if (state.bytes <= CACHE_BYTES && state.pages.size <= 5_000) break;
    state.pages.delete(first);
    state.bytes -= html?.length ?? 0;
  }
}

function siteFor(host: string): Site {
  const { site } = siteOf(host);
  let it = state.sites.get(site);
  if (!it) {
    if (state.sites.size > 5_000) for (const [name, { next }] of state.sites) if (next < clock.now() - DAY_MS) state.sites.delete(name);
    state.sites.set(site, it = { queue: Promise.resolve(), next: 0, robots: new Map() });
  }
  return it;
}

const isBusy = (status: number) => status === 429 || status === 408 || status === 425 || status >= 500;

/** One request, in the site's turn. */
async function inTurn(url: URL, limit: number, accept: string, pauseMs: number, signal?: AbortSignal): Promise<Answer> {
  const site = siteFor(url.hostname);
  const before = site.queue;
  let done!: () => void;
  site.queue = new Promise<void>((resolve) => { done = resolve; });
  try {
    await before;
    signal?.throwIfAborted();
    const wait = site.next - clock.now();
    if (wait > LONGEST_PAUSE_MS) throw new Refused('the site wants longer pauses', true);
    if (wait > 0) await clock.sleep(wait, signal);
    const timeout = AbortSignal.timeout(network.timeLimitMs);
    const ends = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let wishMs = 0;
    try {
      const answer = await get(url, await addressOf(url.hostname.replace(/\.$/, ''), ends), limit, ends, accept);
      // before the next in line has its turn
      if (isBusy(answer.status)) wishMs = Math.min((parseRetryAfter(answer.headers['retry-after'] ?? null) ?? 0) * 1000, DAY_MS);
      return answer;
    } catch (e) {
      signal?.throwIfAborted();
      if (e instanceof Refused) throw e;
      throw new Refused(timeout.aborted ? 'timeout' : 'connection error', true);
    } finally {
      site.next = clock.now() + Math.max(pauseMs, wishMs);
    }
  } finally {
    done();
  }
}

/** Follows redirects; `may` is asked before each step. */
async function follow(from: string, limit: number, accept: string, may: (url: URL) => Promise<number>, signal?: AbortSignal): Promise<Answer & { url: URL }> {
  let url = usable(from);
  for (let steps = 0; ; steps++) {
    const answer = await inTurn(url, limit, accept, await may(url), signal);
    const { location } = answer.headers;
    if (![301, 302, 303, 307, 308].includes(answer.status) || !location) return { ...answer, url };
    if (steps >= REDIRECTS) throw new Refused('too many redirects');
    let next: string;
    try { next = new URL(location, url).href; } catch { throw new Refused('a redirect to nowhere'); }
    url = usable(next);
  }
}

/** null: it can't be read now. Without a robots.txt everything may be read; a server that fails may have one. */
async function loadRobots(origin: string): Promise<Robots | null> {
  try {
    const { status, body } = await follow(`${origin}/robots.txt`, ROBOTS_SIZE_LIMIT, 'text/plain, */*;q=0.1', async () => PAUSE_MS);
    if (status < 300) return readRobots(decode(body));
    return status >= 400 && status < 500 && status !== 429 ? readRobots('') : null;
  } catch (e) {
    if (e instanceof Refused && e.again) return null;
    throw e; // no such site, not a public address
  }
}

/** The pause this site wants after the request, in ms. Throws when it doesn't want this page read. */
async function askRobots(url: URL, signal?: AbortSignal): Promise<number> {
  const site = siteFor(url.hostname);
  let known = site.robots.get(url.origin);
  if (!known || known.until < clock.now()) {
    // One for all who wait for it. So nobody's `signal` ends it: its time is limited anyway
    const it = { until: Infinity, rules: loadRobots(url.origin) };
    const lasts = (ms: number) => { it.until = clock.now() + ms; };
    it.rules.then((rules) => lasts(rules ? DAY_MS : SOON_MS), () => lasts(DAY_MS));
    site.robots.set(url.origin, known = it);
  }
  const rules = await orStop(known.rules, signal);
  if (!rules) throw new Refused('robots.txt can\'t be read', true);
  if (!isAllowed(rules, url.pathname + url.search)) throw new Refused('robots.txt says no');
  return Math.max(PAUSE_MS, (rules.pauseS ?? 0) * 1000);
}

async function open(address: string, signal?: AbortSignal): Promise<Opened> {
  try {
    const { status, headers, body, url } = await follow(address, SIZE_LIMIT, 'text/html, application/xhtml+xml;q=0.9', (u) => askRobots(u, signal), signal);
    if (headers['cf-mitigated']) return no('a bot check');
    if (isBusy(status)) return no(`HTTP ${status}`, true);
    if (status !== 200) return no(`HTTP ${status}`);
    const type = headers['content-type'] ?? '';
    if (type && !/^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) return no('no web page');
    return { kind: 'page', url: url.href, on: new Date(clock.now()).toISOString().slice(0, 10), html: decode(body, type) };
  } catch (e) {
    if (e instanceof Refused) return no(e.why, e.again);
    throw e;
  }
}

/** Opens a page, or gives the one opened today. Throws only when `signal` ends it. */
export async function openPage(address: string, signal?: AbortSignal): Promise<Opened> {
  let key: string;
  try { key = usable(address).href; } catch (e) { return no((e as Refused).why); }
  const kept = state.pages.get(key);
  if (kept && kept.until > clock.now()) {
    return kept.failure ?? { kind: 'page', url: kept.url, on: kept.on, html: brotliDecompressSync(kept.html!).toString('utf8') };
  }
  signal?.throwIfAborted();
  let it = state.onTheWay.get(key);
  if (!it) {
    const stop = new AbortController();
    const mine: OnTheWay = it = { opened: openAndKeep(key, stop.signal), waiting: 0, stop };
    state.onTheWay.set(key, mine);
    const arrived = () => { if (state.onTheWay.get(key) === mine) state.onTheWay.delete(key); };
    mine.opened.then(arrived, arrived);
  }
  it.waiting++;
  try {
    return await orStop(it.opened, signal);
  } finally {
    if (!--it.waiting && signal?.aborted) {
      if (state.onTheWay.get(key) === it) state.onTheWay.delete(key);
      it.stop.abort(signal.reason);
    }
  }
}

async function openAndKeep(key: string, signal: AbortSignal): Promise<Opened> {
  const opened = await open(key, signal);
  if (opened.kind === 'page') {
    const html = brotliCompressSync(opened.html, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
    keep(key, { until: clock.now() + DAY_MS, url: opened.url, on: opened.on, html });
  } else keep(key, { until: clock.now() + (opened.again ? SOON_MS : DAY_MS), url: key, on: '', failure: opened });
  return opened;
}
