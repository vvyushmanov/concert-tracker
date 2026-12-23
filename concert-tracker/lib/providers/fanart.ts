/** fanart.tv: photos of artists, by MBID. Needs a key (FANART_API_KEY, global). */
import { takeTurn } from './clock';
import { ask, askAgain, found, isObject, notFound, retryable, type Asker, type Lookup } from './lookup';

export const FANART = 'fanart';
/** It publishes no limit. */
const APART_MS = 250;

/** An image, and what it shows. */
export interface Image {
  url: string;
  what: string;
}

/** The one with the highest `key`, the first of equals. */
function top(images: unknown, key: 'likes' | 'id'): string | null {
  if (!Array.isArray(images)) throw new Error('images that are no list');
  let best: { url: string; n: number } | null = null;
  for (const image of images) {
    const n = Number(image?.[key] || 0);
    if (typeof image?.url !== 'string' || !image.url.startsWith('http') || !Number.isInteger(n)) throw new Error('an image without an address');
    if (!best || n > best.n) best = { url: image.url, n };
  }
  return best && best.url;
}

/** The best image of an artist: a photo, a wide one, the logo, or the newest album's cover. */
export function pickImage(entry: any): Image | null {
  for (const what of ['artistthumb', 'artistbackground', 'hdmusiclogo']) {
    const url = top(entry[what] ?? [], 'likes');
    if (url) return { url, what };
  }
  const albums = entry.albums ?? {};
  if (!isObject(albums)) throw new Error('albums that are no object');
  const url = top(Object.values(albums).flatMap((album: any) => {
    if (!isObject(album) || !Array.isArray(album.albumcover ?? [])) throw new Error('an album that is none');
    return album.albumcover ?? [];
  }), 'id');
  return url ? { url, what: 'albumcover' } : null;
}

/** What it puts into the entry of an artist. An answer with none of them is something else, like a notice. */
const ENTRY = ['name', 'mbid_id', 'albums', 'artistthumb', 'artistbackground', 'hdmusiclogo', 'musiclogo', 'musicbanner', 'cdart', 'albumcover'];

export function fanartImage(mbid: string, apiKey: string, who: Asker): Promise<Lookup<Image>> {
  // FANART_URL: the tests' own
  const url = new URL(`/v3/music/${mbid}`, process.env.FANART_URL || 'https://webservice.fanart.tv');
  url.search = new URLSearchParams({ api_key: apiKey }).toString();
  return askAgain(async () => {
    await takeTurn(FANART, APART_MS, who.signal);
    return ask(url, 10, (body) => {
      if (!isObject(body)) throw new Error('not a JSON object');
      const keys = Object.keys(body);
      if (body.status === 'error' || 'error message' in body || 'error' in body) throw new Error(`an error: ${JSON.stringify(body).slice(0, 120)}`);
      if (keys.length > 0 && !keys.some((key) => ENTRY.includes(key))) throw new Error(`no entry of an artist: ${JSON.stringify(body).slice(0, 120)}`);
      const image = pickImage(body); // {}: it doesn't know them
      return image ? found(image) : notFound('no images');
    }, {
      signal: who.signal,
      explain: (status, body) => {
        if (status !== 404) return null;
        return String(body?.['error message'] ?? '').toLowerCase().includes('not found') ? notFound('no entry (404)')
          : retryable("HTTP 404 without fanart.tv's own words", { status });
      },
    });
  }, `fanart.tv, ${mbid}`, who);
}
