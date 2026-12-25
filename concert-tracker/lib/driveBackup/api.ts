/**
 * The calls of Google Drive's API this app makes (#326), docs/BACKUP.md. With `drive.file` it sees the files it
 * has put there, and no others. Server only. Never log a token or the address of an upload.
 */
import { type As, ask, type Body, DONE, json, type Reply, text } from '@/lib/google/http';

export interface DriveFile {
  id: string;
  name: string;
  folder: boolean;
  /** Unix seconds. */
  at: number;
  bytes: number;
  /** Google's own, of what is in it now. */
  md5: string | null;
  /** What this app has written on it. Nobody else sees that. 124 bytes each, with its name. */
  labels: Record<string, string>;
}

const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,createdTime,size,md5Checksum,appProperties';
/** Slower than 100 KB a second is no connection for this. */
const timeFor = (bytes: number) => 60_000 + Math.ceil(bytes / 100);

/** Another address for the tests' server only. */
const base = () => process.env.GOOGLE_ACCOUNTS_URL || 'https://www.googleapis.com';
const call = <T>({ access, signal }: As, url: string, init: RequestInit, read: (r: Response) => T | null | Promise<T | null>, timeoutMs?: number) =>
  ask(url, { ...init, headers: { Authorization: `Bearer ${access}`, ...init.headers } }, read, { signal, timeoutMs, api: 'Google Drive API' });
const files = (query: Record<string, string>, id = '') => `${base()}/drive/v3/files${id && `/${encodeURIComponent(id)}`}?${new URLSearchParams(query)}`;
const asJson = (body: object, headers = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', ...headers }, body: JSON.stringify(body) });

function fileOf(f: Body): DriveFile | null {
  if (!text(f?.id)) return null;
  return {
    id: f!.id, name: text(f!.name) ?? '', folder: f!.mimeType === FOLDER, at: Math.floor(Date.parse(f!.createdTime) / 1000) || 0,
    bytes: Number(f!.size) || 0, md5: text(f!.md5Checksum), labels: f!.appProperties ?? {},
  };
}

/** All the app has put there that isn't in the bin, nor in a folder that is. Not what somebody else shares with them: that is another user's. */
export async function listFiles(as: As): Promise<Reply<DriveFile[]>> {
  const all: DriveFile[] = [];
  let page = '';
  // A page may be empty though more follow
  do {
    const reply = await call(as, files({ q: "trashed = false and 'me' in owners", spaces: 'drive', pageSize: '1000', fields: `nextPageToken,files(${FIELDS})`, ...(page && { pageToken: page }) }), {},
      json((body) => (Array.isArray(body?.files) ? { files: body.files as Body[], next: text(body.nextPageToken) ?? '' } : null)));
    if (reply.kind !== 'ok') return reply;
    all.push(...reply.value.files.flatMap((f) => fileOf(f) ?? []));
    page = reply.value.next;
  } while (page);
  return { kind: 'ok', value: all };
}

/** A new folder. Its ID. */
export const makeFolder = (as: As, name: string, labels: Record<string, string>) =>
  call(as, files({ fields: 'id' }), asJson({ name, mimeType: FOLDER, appProperties: labels }), json((body) => text(body?.id)));

/** In two steps, as Google wants it from 5 MB on: what it is, then all of it at once. What is there now. */
export async function upload(as: As, folder: string, name: string, labels: Record<string, string>, content: Buffer<ArrayBuffer>): Promise<Reply<DriveFile>> {
  const begun = await call(as, `${base()}/upload/drive/v3/files?${new URLSearchParams({ uploadType: 'resumable', fields: FIELDS })}`,
    asJson({ name, parents: [folder], mimeType: 'application/json', appProperties: labels }, { 'X-Upload-Content-Type': 'application/json', 'X-Upload-Content-Length': String(content.length) }),
    (r) => text(r.headers.get('location')));
  if (begun.kind !== 'ok') return begun;
  return call(as, begun.value, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: content }, json(fileOf), timeFor(content.length));
}

/** What is in a file; no more than `most` bytes are taken. */
export const download = (as: As, id: string, most: number) =>
  call(as, files({ alt: 'media' }, id), {}, async (r) => {
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += part.length;
      if (bytes > most) return null; // leaving the loop closes the connection
      parts.push(part);
    }
    return Buffer.concat(parts);
  }, timeFor(most));

/** For good, not into the bin. */
export const removeFile = (as: As, id: string) => call(as, files({}, id), { method: 'DELETE' }, () => DONE);
