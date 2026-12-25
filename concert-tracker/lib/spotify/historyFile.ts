/**
 * Spotify's file "Extended streaming history" (#180), docs/SPOTIFY.md, read in the browser: of each
 * entry only the time, the length, the artist and the track are looked at. The rest (addresses,
 * devices, countries) goes nowhere.
 *
 * The file is a zip of JSON files, each with all plays of a time after one another.
 */
import { unzipSync } from 'fflate';

export interface GivenFile {
  name: string;
  bytes: Uint8Array;
}
/** [Unix seconds, artist, Spotify's ID of the track or 'local'] */
export type Play = [number, string, string];
/** Unix seconds, both ends included: every play in between is known. */
export interface Range {
  from: number;
  to: number;
}
export interface History {
  /** In order of time, all of them inside the ranges. */
  plays: Play[];
  /** In order of time, apart from each other. */
  ranges: Range[];
  /** Entries that aren't counted: under 30 seconds; no song. */
  short: number;
  other: number;
}
/** What the user can do something about. */
export class NotAHistory extends Error {
  readonly name = 'NotAHistory';
}

/** Spotify itself counts a play from here on. */
export const LEAST_MS = 30_000;
const TRACK = /^spotify:track:([0-9A-Za-z]{22})$/;
const ASK_FOR = 'Ask Spotify for "Extended streaming history" and choose the zip it sends you.';

const isJson = (name: string) => /\.json$/i.test(name) && !/(^|\/)(\.|__MACOSX)/.test(name);
/** Music videos and podcasts to watch: their plays count, but their file says nothing about the songs heard at the time. */
const isVideo = (name: string) => /video[^/]*$/i.test(name);

/** `onFile`: before each JSON file, so that the page can say how far it is. */
export async function readHistory(given: GivenFile[], onFile: (done: number, all: number) => Promise<void> | void = () => {}): Promise<History> {
  // The zip once for its list, then one file at a time: unpacked they are hundreds of megabytes.
  const files: { name: string; zip: number | null; bytes: () => Uint8Array }[] = [];
  given.forEach(({ name, bytes }, zip) => {
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return void files.push({ name, zip: null, bytes: () => bytes });
    try {
      unzipSync(bytes, { filter: (inside) => {
        if (isJson(inside.name)) files.push({ name: inside.name, zip, bytes: () => unzipSync(bytes, { filter: (f) => f.name === inside.name })[inside.name] });
        return false;
      } });
    } catch {
      throw new NotAHistory(`${name} is damaged. Download it again.`);
    }
  });

  const plays: Play[] = [];
  // A zip has everything from its first play to its last one. Files chosen one by one may have others missing between them.
  const ranges: Range[] = [];
  const ofZip = new Map<number, Range>();
  let short = 0;
  let other = 0;
  let known = false;
  let account = false;
  for (const [i, file] of files.entries()) {
    await onFile(i, files.length);
    let entries: unknown;
    try {
      entries = JSON.parse(new TextDecoder().decode(file.bytes()));
    } catch {
      if (file.zip === null) throw new NotAHistory(`${file.name} is neither a zip nor JSON. ${ASK_FOR}`);
      throw new NotAHistory(`${file.name} in the zip can't be read. Download it again.`);
    }
    if (!Array.isArray(entries)) continue; // Something else that Spotify packs in
    let from = Infinity;
    let to = -Infinity;
    for (const entry of entries) {
      if (typeof entry?.endTime === 'string' && 'msPlayed' in entry) account = true;
      if (typeof entry?.ts !== 'string' || !('ms_played' in entry)) continue;
      const at = Math.floor(Date.parse(entry.ts) / 1000);
      if (!Number.isFinite(at)) continue;
      known = true;
      from = Math.min(from, at);
      to = Math.max(to, at);
      const artist = typeof entry.master_metadata_album_artist_name === 'string' ? entry.master_metadata_album_artist_name.trim().slice(0, 255) : '';
      if (!artist) other++;
      else if (!(entry.ms_played >= LEAST_MS)) short++;
      else plays.push([at, artist, TRACK.exec(entry.spotify_track_uri ?? '')?.[1] ?? 'local']);
    }
    if (from > to || isVideo(file.name)) continue;
    const whole = file.zip === null ? undefined : ofZip.get(file.zip);
    if (whole) Object.assign(whole, { from: Math.min(whole.from, from), to: Math.max(whole.to, to) });
    else {
      ranges.push({ from, to });
      if (file.zip !== null) ofZip.set(file.zip, ranges.at(-1)!);
    }
  }
  await onFile(files.length, files.length);
  if (!known) throw new NotAHistory(account ? `That is the short history from "Account data": one year, without the tracks. ${ASK_FOR}` : `There is no streaming history in it. ${ASK_FOR}`);
  if (ranges.length === 0) throw new NotAHistory(`Only videos are in it. The songs are in the files named "Streaming_History_Audio", or choose the whole zip.`);

  const covered = apart(ranges);
  let r = 0;
  const inside = plays.sort((a, b) => a[0] - b[0]).filter(([at]) => {
    while (r < covered.length && covered[r].to < at) r++;
    return r < covered.length && covered[r].from <= at;
  });
  return { plays: inside, ranges: covered, short, other };
}

/** Those that overlap as one, in order of time. */
export function apart(ranges: Range[]): Range[] {
  const joined: Range[] = [];
  for (const { from, to } of [...ranges].sort((a, b) => a.from - b.from)) {
    const last = joined.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else joined.push({ from, to });
  }
  return joined;
}

/** What one request takes: a stretch of time and all plays in it. */
export interface Part extends Range {
  artists: string[];
  /** Beside `artists` Spotify's IDs of them, where a backup has them (lib/backup/import.ts): the file itself hasn't. */
  artistIds?: (string | null)[];
  /** [Unix seconds, index in `artists`, track] */
  plays: [number, number, string][];
}

/** In order of time, so that whatever has arrived when it breaks off is complete up to there. */
export function parts({ plays, ranges }: Pick<History, 'plays' | 'ranges'>, size = 5000): Part[] {
  const all: Part[] = [];
  let next = 0;
  for (const range of ranges) {
    let { from } = range;
    do {
      let end = next;
      while (end < plays.length && plays[end][0] <= range.to && (end - next < size || plays[end][0] === plays[end - 1][0])) end++;
      const mine = plays.slice(next, end);
      const more = end < plays.length && plays[end][0] <= range.to;
      const to = more ? mine.at(-1)![0] : range.to;
      const names = new Map<string, number>();
      const rows = mine.map(([at, artist, track]): [number, number, string] => {
        if (!names.has(artist)) names.set(artist, names.size);
        return [at, names.get(artist)!, track];
      });
      all.push({ from, to, artists: [...names.keys()], plays: rows });
      from = to; // They touch: together they are one stretch
      next = end;
    } while (next < plays.length && plays[next][0] <= range.to);
  }
  return all;
}
