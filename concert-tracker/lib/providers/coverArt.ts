/**
 * The Cover Art Archive (of MusicBrainz and the Internet Archive): the front cover of a release.
 *
 * It keeps them in the archive.org item `mbid-<release MBID>`. This asks archive.org itself, and
 * gives the file's own address: coverartarchive.org only redirects there, and took 5 to 13 s for
 * it (#69), longer than Next's image optimizer waits.
 *
 * No key. The covers belong to their copyright holders, the archive offers them "at your own risk":
 * they are linked, never copied into this project.
 */
import { takeTurn } from './clock';
import type { Image } from './fanart';
import { ask, askAgain, failed, found, isObject, notFound, retryable, type Asker, type Lookup } from './lookup';

export const COVER_ART = 'coverartarchive';
/** It publishes no limit. */
const APART_MS = 1000;
// ARCHIVE_ORG_URL: the tests' own
const address = (path: string) => new URL(path, process.env.ARCHIVE_ORG_URL || 'https://archive.org');

async function get<T>(path: string, read: (body: any) => Lookup<T>, { signal }: Asker): Promise<Lookup<T>> {
  await takeTurn(COVER_ART, APART_MS, signal);
  return ask(address(path), 15, read, { signal });
}

/** The id of the front image in an item's index. null: it has none, or not in this size yet. */
function frontOf(index: any): string | null {
  if (!Array.isArray(index?.images)) throw new Error("no 'images' list");
  for (const image of index.images) {
    if (typeof image?.front !== 'boolean') throw new Error("an image that doesn't say whether it is the front");
    if (!image.front || !('500' in (image.thumbnails ?? {}))) continue;
    const id = String(image.id ?? '');
    if (!/^\d+$/.test(id)) throw new Error(`an image with the id ${JSON.stringify(image.id)}`);
    return id;
  }
  return null;
}

/**
 * A file that was refused with 403 or 404, explained by the item's metadata: {} for an item that
 * isn't there, `is_dark` for one taken down, else the list of its files. The error page alone could
 * be a wrong address, or a proxy. And a 403 is about this item: there is no key to refuse.
 */
async function whyRefused(item: string, status: number, who: Asker): Promise<Lookup<never>> {
  const why = await get(`/metadata/${item}`, (data) => {
    if (isObject(data) && (Object.keys(data).length === 0 || data.is_dark === true)) return notFound(`no item ${item}`);
    if (!Array.isArray(data?.files)) throw new Error("no 'files' list");
    if (!data.files.some((file: any) => file.name === 'index.json')) return notFound(`${item} has no index`);
    return retryable(`HTTP ${status} for an item that exists`, { status });
  }, who);
  return failed(why) && why.status !== status ? retryable(`HTTP ${status}, and its metadata: ${why.detail}`, why) : why;
}

/** The front cover of a release, 500 px wide. */
export function frontCover(release: string, who: Asker): Promise<Lookup<Image>> {
  const item = `mbid-${release}`;
  return askAgain(async () => {
    const answer = await get(`/download/${item}/index.json`, (index) => {
      const front = frontOf(index);
      return front === null ? notFound(`${item} has no front cover`)
        : found({ url: address(`/download/${item}/${item}-${front}_thumb500.jpg`).href, what: 'frontcover' });
    }, who);
    return failed(answer) && (answer.status === 403 || answer.status === 404) ? whyRefused(item, answer.status, who) : answer;
  }, `Cover Art Archive, ${release}`, who);
}
