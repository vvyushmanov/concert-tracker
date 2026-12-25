/**
 * Which of the files on a user's Google Drive are copies of their backup, and which of them are kept (#326).
 * Pure functions.
 */
import type { DriveFile } from './api';

export interface Copy {
  id: string;
  /** Unix seconds. */
  at: number;
  bytes: number;
  md5: string;
  /** Of what the user has in it: the same sum, the same data. */
  sum: string;
  /** The address of the server that made it, and for which of its users: one may have two profiles there. */
  server: string;
  user: string;
}

/** The last copy of each of so many days, and of each of so many months, that have one. */
const DAYS = 10;
const MONTHS = 12;

/** As it goes on a file: Google takes 124 bytes, with the name of the label. */
export const serverLabel = (origin: string) => origin.slice(0, 100);

/** The newest first. A file whose content isn't what was put there is none: it broke on the way, or the user has changed it. */
export const copiesIn = (files: DriveFile[]): Copy[] =>
  files.flatMap(({ id, at, bytes, md5, folder, labels: { server, user, sum, md5: sent } }) => (!folder && md5 && md5 === sent && sum && server && user ? [{ id, at, bytes, md5, sum, server, user }] : []))
    .sort((a, b) => b.at - a.at);

/**
 * What can go, of one user's copies from one server, the newest first. The months are there for what is noticed late:
 * something lost by mistake is missing in every copy of the days after it.
 */
export function tooMany(copies: Copy[]): Copy[] {
  const kept = new Set<Copy>();
  for (const [length, most] of [['YYYY-MM-DD'.length, DAYS], ['YYYY-MM'.length, MONTHS]]) {
    const last = new Map<string, Copy>();
    for (const copy of copies) {
      const span = new Date(copy.at * 1000).toISOString().slice(0, length);
      if (!last.has(span) && last.size < most) last.set(span, copy);
    }
    last.forEach((copy) => kept.add(copy));
  }
  return copies.filter((copy) => !kept.has(copy));
}
