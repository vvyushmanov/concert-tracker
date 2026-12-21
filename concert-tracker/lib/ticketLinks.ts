/**
 * Ticket links as the scrapers store them in `Concert.ticketLinks` (a JSON
 * array as text). Each element is `{ vendor, url, price? }`, where `url` is
 * usually relative to the event page (`lkt_78128.html` on concerts-metal.com).
 * Older rows may hold plain URL strings. The same offer can appear twice.
 */

export interface TicketLink {
  url: string;
  vendor: string | null;
  price: string | null;
  /** Button text, e.g. "Ticketmaster · 45 EUR". */
  label: string;
}

/** Resolve `href` against the event page; keep only http(s) URLs. */
function resolveUrl(href: string, eventUrl: string | null | undefined): string | null {
  try {
    const url = eventUrl ? new URL(href, eventUrl) : new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function text(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const s = String(value).trim();
  return s ? s : null;
}

/**
 * Turn the stored value (the JSON text or an already parsed array) into
 * clickable links: absolute URLs, one per URL, with a readable label.
 */
export function normalizeTicketLinks(raw: unknown, eventUrl?: string | null): TicketLink[] {
  let items: unknown = raw;
  if (typeof raw === 'string') {
    try {
      items = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(items)) return [];

  const seen = new Set<string>();
  const links: TicketLink[] = [];
  for (const item of items) {
    let href: string | null;
    let vendor: string | null = null;
    let price: string | null = null;
    if (typeof item === 'string') {
      href = text(item);
    } else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      href = text(o.url) ?? text(o.href);
      vendor = text(o.vendor);
      price = text(o.price);
    } else {
      continue;
    }
    if (!href) continue;
    const url = resolveUrl(href, eventUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const label = [vendor ?? 'Tickets', price].filter(Boolean).join(' · ');
    links.push({ url, vendor, price, label });
  }
  return links;
}
