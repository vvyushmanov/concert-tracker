/**
 * What a concert row on the concerts page says: who, what event, the lowest
 * ticket price, and the month it falls in. Pure functions, unit-tested in
 * tests/concert-helpers.test.ts.
 */

import { concertDay, utcDayStart } from './concertDates';
import { normalizeText, type ListArtist } from './concertList';
import { normalizeTicketLinks } from './ticketLinks';

export interface RowConcert {
  eventName: string;
  dateStart: number;
  dateEnd?: number | null;
  /** JSON array as text, as stored in Concert.performers. */
  performers?: string | null;
  /** isFestival(), where the performers aren't sent (lib/pageConcert.ts). */
  festival?: boolean;
  artists?: { isPrimary: boolean; artist: ListArtist }[];
}

/** A festival lists at least this many performers (or runs over several days). */
export const FESTIVAL_MIN_PERFORMERS = 8;

/** How many artist names a row shows before "+N". */
export const ROW_MAX_ARTISTS = 3;

function parseJsonArray(raw: string | null | undefined): unknown[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function primaryArtist(c: Pick<RowConcert, 'artists'>): ListArtist | null {
  const list = c.artists ?? [];
  return (list.find((a) => a.isPrimary) ?? list[0])?.artist ?? null;
}

/**
 * A festival runs over several days or lists many performers. Neither a
 * "Fest" in the name (tours are called "Shred Fest 2027") nor the source's
 * event type (not stored) is a reliable sign.
 */
export function isFestival(c: RowConcert): boolean {
  if (c.festival !== undefined) return c.festival;
  if (c.dateEnd != null && utcDayStart(c.dateEnd) > utcDayStart(c.dateStart)) return true;
  const performers = parseJsonArray(c.performers).length;
  return Math.max(performers, c.artists?.length ?? 0) >= FESTIVAL_MIN_PERFORMERS;
}

/**
 * The artists a row is titled with: the ones the user follows, their favorites
 * first (#15), then the most played. When the search matches performers, those
 * come before them, followed or not: the user is looking for them.
 */
export function rowArtists(c: RowConcert, query = ''): string[] {
  const all = (c.artists ?? []).map((a) => a.artist);
  const followed = all
    .filter((a) => a.followed)
    .sort((a, b) => Number(b.favorite ?? false) - Number(a.favorite ?? false) || (b.playcount ?? 0) - (a.playcount ?? 0));
  const q = normalizeText(query.trim());
  const matched = q ? all.filter((a) => normalizeText(a.name).includes(q)) : [];
  const names = [...matched, ...followed].map((a) => a.name);
  const unique = Array.from(new Set(names));
  if (unique.length > 0) return unique;
  // Not one followed artist on the concert (shouldn't happen on this page):
  // fall back to the headliner.
  const primary = primaryArtist(c);
  return primary ? [primary.name] : [];
}

/** Who a short line names: the user's favorites on the bill (#15), as many as a row has room for; otherwise the headliner. */
export function leadName(c: Pick<RowConcert, 'artists'>): string {
  const favorites = (c.artists ?? []).map((a) => a.artist).filter((a) => a.favorite).sort((a, b) => (b.playcount ?? 0) - (a.playcount ?? 0));
  return favorites.length > 0 ? artistsLabel(favorites.map((a) => a.name)) : primaryArtist(c)?.name ?? 'Unknown Artist';
}

/** "A · B · C +2". */
export function artistsLabel(names: string[], max = ROW_MAX_ARTISTS): string {
  if (names.length <= max) return names.join(' · ');
  return `${names.slice(0, max).join(' · ')} +${names.length - max}`;
}

/** The event name without the "Headliner - " prefix the source puts on tours. */
export function tourName(c: RowConcert): string {
  const primary = primaryArtist(c);
  if (primary) {
    const prefix = `${primary.name} - `;
    if (c.eventName.toLowerCase().startsWith(prefix.toLowerCase())) {
      return c.eventName.slice(prefix.length).trim();
    }
  }
  return c.eventName;
}

/** "Tour 2027", "Tour", "2027": a tour name that tells nothing about the show. */
export function isGenericTour(name: string): boolean {
  return /^(tour)?\s*(\d{4})?$/i.test(name.trim());
}

/**
 * The line under the artists: "Festival · Name", "with headliner X · Tour",
 * the tour name, or null when it would only repeat the artists or say
 * nothing ("Tour 2027").
 */
export function eventLine(c: RowConcert, shownArtists: string[]): string | null {
  if (isFestival(c)) return `Festival · ${c.eventName}`;
  const primary = primaryArtist(c);
  const raw = tourName(c);
  const tour = isGenericTour(raw) ? '' : raw;
  const shown = new Set(shownArtists.map(normalizeText));
  if (primary && !shown.has(normalizeText(primary.name))) {
    return tour && normalizeText(tour) !== normalizeText(primary.name)
      ? `with headliner ${primary.name} · ${tour}`
      : `with headliner ${primary.name}`;
  }
  if (!tour || shown.has(normalizeText(tour))) return null;
  return tour;
}

export interface Price {
  amount: number;
  currency: string;
}

/** "66.4 EUR" → { amount: 66.4, currency: "EUR" }; a zero price means unknown. */
export function parsePrice(raw: unknown): Price | null {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(\d+(?:[.,]\d+)?)\s*([A-Za-z]{3})$/);
  if (!m) return null;
  const amount = Number(m[1].replace(',', '.'));
  return amount > 0 ? { amount, currency: m[2].toUpperCase() } : null;
}

/**
 * The lowest ticket price, in the currency most offers use. Counts the same
 * offers the concert panel lists: usable URLs, each once. Takes the stored
 * JSON text or the links the API already parsed. `first`: a currency that
 * comes before the most used one, when there is an offer in it.
 */
export function lowestPrice(ticketLinks: string | unknown[] | null | undefined, eventUrl?: string | null, first?: string): Price | null {
  const prices = normalizeTicketLinks(ticketLinks, eventUrl)
    .map((t) => parsePrice(t.price))
    .filter((p): p is Price => p !== null);
  if (prices.length === 0) return null;
  const count = new Map<string, number>();
  for (const p of prices) count.set(p.currency, (count.get(p.currency) ?? 0) + 1);
  const currency = first && count.has(first) ? first : [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  const amount = Math.min(...prices.filter((p) => p.currency === currency).map((p) => p.amount));
  return { amount, currency };
}

/**
 * "€66", or "66 GBP" for a currency Intl doesn't know. `exact` keeps the
 * cents ("€66.40", one ticket offer); the default rounds ("from €66").
 */
export function formatPrice(p: Price, exact = false): string {
  const amount = exact ? p.amount : Math.round(p.amount);
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: p.currency,
      minimumFractionDigits: exact && !Number.isInteger(amount) ? 2 : 0,
      maximumFractionDigits: exact ? 2 : 0,
    }).format(amount);
  } catch {
    return `${amount} ${p.currency}`;
  }
}

export interface MonthGroup<T> {
  /** "2027-01". */
  key: string;
  /** "January 2027". */
  label: string;
  items: T[];
}

/** Consecutive concerts of the same month, in the order given. */
export function groupByMonth<T extends { dateStart: number }>(list: T[]): MonthGroup<T>[] {
  const groups: MonthGroup<T>[] = [];
  for (const c of list) {
    const day = concertDay(c.dateStart);
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.items.push(c);
    } else {
      const label = day.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
      groups.push({ key, label, items: [c] });
    }
  }
  return groups;
}
