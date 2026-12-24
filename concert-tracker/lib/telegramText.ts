/**
 * The message about new concerts as Telegram shows it (#9): who plays where and when, the
 * favorites first, a line per artist. Pure functions, no database.
 */
import { format } from 'date-fns';
import { concertDay } from '@/lib/concertDates';
import { rowArtists, type RowConcert } from '@/lib/concertRow';
import { cut } from '@/lib/cut';
import { hasFavorite } from '@/lib/newsRules';

export type MessageConcert = RowConcert & { id: number; cityMapping: { originalCity: string } };

/** Lines of artists, and dates in one line. */
const MAX_ARTISTS = 10;
const MAX_DATES = 4;
/** Telegram takes 4,096 characters: these keep the longest message below that. */
const MAX_NAME = 60;
const MAX_CITY = 30;

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const short = (s: string, max: number) => escape(cut(s, max) === s ? s : `${cut(s, max - 1).trimEnd()}…`);

/** Any other message, as it is under the bell. */
export const noticeText = (message: string, link: string | null): string =>
  `${escape(message)}${link ? `\n\n<a href="${escape(link)}">Open the trip</a>` : ''}`;

interface Group {
  name: string;
  favorite: boolean;
  plays: number;
  concerts: MessageConcert[];
}

function groups(concerts: MessageConcert[]): Group[] {
  const by = new Map<string, Group>();
  for (const c of concerts) {
    const name = rowArtists(c)[0] ?? c.eventName;
    const artist = c.artists?.find((a) => a.artist.name === name)?.artist;
    const group = by.get(name) ?? { name, favorite: false, plays: artist?.playcount ?? 0, concerts: [] };
    group.favorite ||= hasFavorite(c);
    group.concerts.push(c);
    by.set(name, group);
  }
  return Array.from(by.values()).sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.plays - a.plays || b.concerts.length - a.concerts.length);
}

/** "Sofia 5 Jan, Athens 8 Jan and 3 more"; the year only where it could be the wrong one. */
function dates(concerts: MessageConcert[], today: Date): string {
  const shown = [...concerts].sort((a, b) => a.dateStart - b.dateStart).slice(0, MAX_DATES + (concerts.length === MAX_DATES + 1 ? 1 : 0));
  const list = shown.map((c) => {
    const day = concertDay(c.dateStart);
    const far = day.getTime() - today.getTime() > 300 * 86_400_000;
    return `${short(c.cityMapping.originalCity, MAX_CITY)} ${format(day, far ? 'd MMM yyyy' : 'd MMM')}`;
  });
  const more = concerts.length - shown.length;
  return list.join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/**
 * `link`: where all of them are listed; null when the app doesn't know its own address (PUBLIC_URL).
 * `concerts`: not empty.
 */
export function telegramText(concerts: MessageConcert[], link: string | null, today: Date = new Date()): string {
  const all = groups(concerts);
  const shown = all.slice(0, MAX_ARTISTS);
  const lines = shown.map((group) => `${group.favorite ? '❤️ ' : ''}<b>${short(group.name, MAX_NAME)}</b>: ${dates(group.concerts, today)}`);
  if (all.length > shown.length) lines.push(`…and ${all.length - shown.length} more ${all.length - shown.length === 1 ? 'artist' : 'artists'}`);
  const one = concerts.length === 1;
  const head = one ? '🎸 New concert' : `🎸 ${concerts.length} new concerts`;
  return [head, '', ...lines, ...(link ? ['', `<a href="${escape(link)}">${one ? 'Open it' : 'Open the list'}</a>`] : [])].join('\n');
}
