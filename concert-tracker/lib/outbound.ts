/**
 * Counts what this server asks of others (#396): how many requests to which service, what they said
 * and how long it took. For the metrics (lib/metricsText.ts), and with them the alerts and the dashboard.
 *
 * Node itself tells of every request `fetch` sends, so there is nothing to call and nothing to forget:
 * a service that is new is counted under its host's name until it has a better one in SERVICES. What
 * lib/pageCheck opens goes past `fetch` and isn't counted.
 *
 * Only the service, the status and the time are kept, in memory and since the start of the process.
 * Never an address: Telegram's has the bot's token in it.
 */
import { subscribe } from 'node:diagnostics_channel';

/** By the end of the host's name. The names are those in ProviderCooldown where there is one. */
const SERVICES: [host: string, service: string][] = [
  ['ignav.com', 'ignav'],
  ['travelpayouts.com', 'aviasales'],
  ['setlist.fm', 'setlistfm'],
  ['webservice.fanart.tv', 'fanart'],
  ['transitous.org', 'transitous'],
  ['frankfurter.dev', 'frankfurter'],
  ['nominatim.openstreetmap.org', 'nominatim'],
  ['musicbrainz.org', 'musicbrainz'],
  ['archive.org', 'coverartarchive'],
  ['api.telegram.org', 'telegram'],
  ['spotify.com', 'spotify'],
  ['googleapis.com', 'google'],
  ['accounts.google.com', 'google'],
  // The pictures Next.js makes smaller for the pages
  ['i.scdn.co', 'images'],
  ['assets.fanart.tv', 'images'],
  ['www.concerts-metal.com', 'images'],
  ['cdn.last.fm', 'images'],
];
/** Spotify's photos have a quota of their own, which is used up on many days and harms nobody (docs/SPOTIFY.md). */
export const SPOTIFY_PHOTOS = 'spotify-photos';
/** More names than this can only be a mistake. The rest is "other". */
const MOST_SERVICES = 40;

export function serviceOf(origin: string, path: string): string {
  const host = URL.canParse(origin) ? new URL(origin).hostname : 'other';
  const known = SERVICES.find(([end]) => host === end || host.endsWith(`.${end}`))?.[1] ?? host;
  return known === 'spotify' && path.startsWith('/v1/artists?') ? SPOTIFY_PHOTOS : known;
}

/** Upper ends of the histogram, in seconds. */
export const SECONDS = [0.25, 0.5, 1, 2.5, 5, 10, 30, 60] as const;

export interface ServiceStats {
  /** By HTTP status, or "timeout", "aborted" (we gave up on it), "error" (no connection). */
  codes: Record<string, number>;
  /** How many answers took no longer than SECONDS[i], and longer than the one before; at the end those over all of them. */
  took: number[];
  seconds: number;
}

/** On globalThis: Next.js has a copy of this module for the start of the server, and another one for the routes. */
const state = ((globalThis as { __outbound?: { stats: Map<string, ServiceStats>; watching: boolean } }).__outbound ??= { stats: new Map(), watching: false });

export const outboundStats = (): ReadonlyMap<string, ServiceStats> => state.stats;

function count(service: string, code: string, seconds: number): void {
  const name = state.stats.has(service) || state.stats.size < MOST_SERVICES ? service : 'other';
  let stats = state.stats.get(name);
  if (!stats) state.stats.set(name, (stats = { codes: {}, took: Array(SECONDS.length + 1).fill(0), seconds: 0 }));
  stats.codes[code] = (stats.codes[code] ?? 0) + 1;
  const at = SECONDS.findIndex((most) => seconds <= most);
  stats.took[at < 0 ? SECONDS.length : at]++;
  stats.seconds += seconds;
}

/** What undici, which is Node's `fetch`, says of a request. */
interface Message {
  request: { origin?: unknown; path?: unknown };
  response?: { statusCode: number };
  error?: unknown;
}

/** From now on every request is counted, once. A redirect is a request of its own. */
export function watchRequests(): void {
  if (state.watching) return;
  state.watching = true;
  const open = new WeakMap<object, number>();
  const ended = ({ request }: Message, code: string) => {
    const since = open.get(request);
    if (since === undefined) return; // its answer was counted, and broke off later
    open.delete(request);
    count(serviceOf(String(request.origin), String(request.path)), code, (performance.now() - since) / 1000);
  };
  subscribe('undici:request:create', (message) => { open.set((message as Message).request, performance.now()); });
  subscribe('undici:request:headers', (message) => {
    const status = (message as Message).response?.statusCode ?? 0;
    if (status >= 200) ended(message as Message, String(status)); // a 103 only says that the answer is on its way
  });
  subscribe('undici:request:error', (message) => {
    const name = ((message as Message).error as Error | undefined)?.name;
    ended(message as Message, name === 'TimeoutError' ? 'timeout' : name === 'AbortError' ? 'aborted' : 'error');
  });
}
