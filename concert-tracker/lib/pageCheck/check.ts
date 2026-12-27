/**
 * Is this concert on this page (#347)? Nothing a search says is stored without this check, whoever searched.
 *
 * Confirmed is a claim whose day and city stand beside each other on the page, with the artist there, too.
 * That all three are somewhere on it isn't enough: a shop has the artist in one row and another one's date in
 * the next. Pure functions, no network, no database.
 *
 * What it can't notice: that a page itself is wrong, and that a page means another artist of the same name.
 */
import { parseDayKey } from '@/lib/concertDates';
import { fold, noVenue } from '@/lib/sameShow';
import { isThatDay, type PageDay } from './days';
import { ASIDE, type Page, type PageEvent } from './page';
import { isNotForTickets, isShop, siteOf } from './sites';

export interface Claim {
  artist: string;
  /** The artist's own day, YYYY-MM-DD. */
  day: string;
  /** Of an event of several days. */
  lastDay?: string;
  /** The city under all names it is known by: a page may write any of them. */
  cities: string[];
  venue?: string;
  eventName?: string;
  /** Who else plays. */
  lineup?: string[];
  /** Other names of the artist: any of them on a page will do (lib/artistNames.ts). */
  names?: string[];
  /** Other artists whose names contain this one: "Death Angel" on a page says nothing about Death. */
  longerNames?: string[];
}

/** What of the claim the page says, too. The rest is left out: nothing is stored that no page says. */
export interface Said {
  lastDay: boolean;
  venue: boolean;
  eventName: boolean;
  lineup: string[];
}

export type Missing =
  | 'day' | 'city' | 'artist'
  /** The day is there in another year, by its number or by its day of the week. */
  | 'another year'
  /** Day and city are both there, but not beside each other. */
  | 'not beside'
  /** Day and city stand together, but it is somebody else's concert, or a tribute to the artist. */
  | 'artist not beside'
  /** Or moved to another day. */
  | 'cancelled';

export type Finding =
  | { kind: 'confirmed'; said: Said; ticketUrl?: string }
  | { kind: 'not there'; missing: Missing };

/** Day and city further apart than this aren't "beside each other", however the page is built. */
const BESIDE = 200;
/** A row of a page isn't longer. */
const ROW = 1500;
/** Nor is a heading, or the part of one worth reading. With this and MOST no page can keep us busy for long. */
const HEADING = 500;
const MOST = 2000;

/** Elements that are one entry of a list. */
const ROWS = new Set(['li', 'tr', 'article', '#line']);

const L = '\\p{L}\\p{N}';
const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordsOf = (name: string): string[] => name.match(/[\p{L}\p{N}]+/gu) ?? [];

/** A name as pages write it: whole, with any signs between its words, and "and" as they like. */
function pattern(name: string): RegExp | undefined {
  const folded = fold(name);
  const words = wordsOf(folded.replace(/&/g, ' and '));
  if (!words.length) return folded ? new RegExp(escape(folded), 'gu') : undefined; // "!!!"
  const body = words.map((w) => (w === 'and' && words.length > 1 ? '(?:and|&|und|et|y|n|\\+)' : escape(w))).join(`[^${L}]{0,3}`);
  return new RegExp(`(?<![${L}])${body}(?![${L}])`, 'gu');
}

interface Place { from: number; to: number }

/** Where the names stand, in the order of the text. */
function places(text: string, names: string[]): Place[] {
  const all = names.flatMap((name) => { const p = pattern(name); return p ? [...text.matchAll(p)].map((m) => ({ from: m.index, to: m.index + m[0].length })) : []; });
  return all.sort((a, b) => a.from - b.from || a.to - b.to);
}

/** The first of a list in the order of the text that doesn't begin before `at`. A page can have thousands: never go through all of them for each. */
function firstFrom(list: Place[], at: number): number {
  let low = 0;
  let high = list.length;
  while (low < high) { const middle = (low + high) >> 1; if (list[middle].from < at) low = middle + 1; else high = middle; }
  return low;
}
/** Those that stand between two places of the text. */
function within<T extends Place>(list: T[], from: number, to: number): T[] {
  const found: T[] = [];
  for (let i = firstFrom(list, from); i < list.length && list[i].from < to; i++) if (list[i].to <= to) found.push(list[i]);
  return found;
}
/** Is there exactly one? Doesn't count further than two. */
const isOneWithin = (list: Place[], from: number, to: number): boolean => {
  let n = 0;
  for (let i = firstFrom(list, from); i < list.length && list[i].from < to && n < 2; i++) if (list[i].to <= to) n++;
  return n === 1;
};
const anyWithin = (list: Place[], from: number, to: number): boolean => {
  for (let i = firstFrom(list, from); i < list.length && list[i].from < to; i++) if (list[i].to <= to) return true;
  return false;
};
const apart = (a: Place, b: Place): number => Math.max(a.from - b.to, b.from - a.to);

/** "Freiburg (Breisgau)" is "Freiburg", and "Köln" may be "Koeln". */
function spellings(cities: string[]): string[] {
  const all = new Set<string>();
  for (const city of cities) {
    for (const name of [city.trim(), city.split(/[(,/]/)[0].trim()]) {
      if (!name) continue;
      all.add(name);
      if (/[äöü]/i.test(name)) all.add(name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue'));
    }
  }
  return [...all];
}

const word = (words: string) => new RegExp(`(?<!\\p{L})(?:${words})(?!\\p{L})`, 'u');
const TRIBUTE = word('tribute|tributes|coverband|cover band|cover show|revival band|plays the music of|the music of|the songs of|performed by|hommage a|homenaje a|tributo a');
const CANCELLED = word('cancell?ed(?!\\s(?:or\\s\\p{L}+\\s)?(?:events|shows|concerts|tickets|orders|bookings)(?!\\p{L}))|abgesagt|entfallt|annulee?s?|cancelad[oa]|annullat[oa]|afgelast|geannuleerd|odwolan[aeiy]|zrusen[aeoy]?|iptal(?!\\s+(?!edildi|edilmis|oldu)\\p{L})|otmenen[aoy]?|otkazan[aoi]?|installt|aflyst|avlyst|peruttu');
const MOVED = 'postponed|rescheduled|moved|verschoben|verlegt|reportee?s?|deplacee?s?|aplazad[oa]|trasladad[oa]|posticipat[oa]|rinviat[oa]|spostat[oa]|adiad[oa]|uitgesteld|verplaatst|przelozon[aey]|przeniesion[aey]|prelozen[aeoy]?|presunut[aoy]?';
/** What stands between "moved to" and the day: "a new date:", "Donnerstag, den". */
const FILL = '(?:[\\s,]+(?:a|the|den|dem|der|le|la|il|el|een|einen|neuen|neuer|new|date|data|fecha|termin|datum|\\p{L}{2,8}(?:day|tag|di)|mittwoch))*[\\s:,–-]*$';
/** Off, and nobody knows until when; or known, but then it isn't this day. "Postponed from the autumn" is the new one. */
const POSTPONED = word('(?:postponed|verschoben|reportee?s?|aplazad[oa]|posticipat[oa]|rinviat[oa]|adiad[oa]|uitgesteld|przelozon[aey]|prelozen[aeoy]?|ertelendi)(?!\\s(?:from|von|vom|du|de|del|dal|dello|van|z|ze|iz)(?!\\p{L}))');
/** Said right before the day it is moved to. */
const MOVED_TO = new RegExp(`(?<!\\p{L})(?:${MOVED})\\s(?:to|auf|au|al|para|naar|op|na)(?!\\p{L})${FILL}`, 'u');
/** The same, or only "auf den" and "new date:". */
const NEW_DAY = new RegExp(`(?<!\\p{L})(?:(?:${MOVED})\\s(?:to|auf|au|al|para|naar|op|na)|auf|to|new date|neuer termin|neues datum|ersatztermin|nouvelle date|nueva fecha|nuova data|nova data|nieuwe datum|nowy termin|nowa data|novy termin|yeni tarih)(?!\\p{L})${FILL}`, 'u');
/** "Refunded only if the event is cancelled": what makes it a condition stands before it. */
const IF = word('if|unless|in case|in the event|should|wenn|falls|sollten?|bei absage oder|se (?:il|lo|la|l|o|a|for)|en cas|en caso|in caso|em caso|jesli|jezeli|w przypadku|pokud|v pripade|esli|v sluchae|indien|bij annulering');
/** "Si" is "if" in French and Spanish; in Italian and Czech it is something else, so it depends on the word behind it. */
const SI = word('si');
const AFTER_SI = /^(?:annule|reporte|deplace|cancelad|aplazad|trasladad)/;
/** Behind the word: "may be cancelled if…", "abgesagt werden, wenn…". */
const IF_BEHIND = /^(?:\s(?:werden|wird|or\s\p{L}+|oder\s\p{L}+))*,?\s(?:if|unless|in case|in the event|wenn|falls|sofern|si|en cas|en caso|in caso|em caso|se|jesli|jezeli|pokud|indien|als)(?!\p{L})/u;
const NOT = /(?<!\p{L})(?:not|cannot|can.?t|never|nicht|non|pas|no|nie|may|might|can|could|kann|konnen|konnte|peut|puede|puo|pode)\s(?:be\s|been\s|etre\s|essere\s|ser\s)?$/u;
const TOUR = word('tour|tours|tournee|gira|turne|turnesi|tur|turneia');
/** "…on 23 April in Cologne. Then follow Leipzig and Dresden": not "St. Albans" or "feat. ". */
const SENTENCE_ENDS = /\p{L}{4}[.!?]\s\p{L}/u;
/** "In London on 26 June, followed by Leeds": the city after it has another day. */
const FOLLOWS = word('followed by|moved from|relocated from|gefolgt von|verlegt (?:aus|von)|suivie? (?:de|par)');
/** In a text with several dates, not in a row of one: a band can be called "After the Burial". */
const GOES_ON = word('then|before|after|danach|dann|bevor|nach|puis|avant|apres|luego|antes|despues|potem|zatem|pozniej');

/** Does it say that the concert is off? Not in what the terms say of any concert. */
const isOff = (said: string, isNew: boolean): boolean => said.split(/\n|(?<=\p{L}{3}[.!?])\s/u).some((s) => [CANCELLED, ...(isNew ? [] : [POSTPONED])].some((off) => {
  const found = off.exec(s);
  if (!found) return false;
  const before = s.slice(0, found.index);
  const isIf = IF.test(before) || (AFTER_SI.test(found[0]) && SI.test(before)) || IF_BEHIND.test(s.slice(found.index + found[0].length));
  return !isIf && !NOT.test(before.slice(-30));
}));

/** So many days that stand near the city are tried. */
const MOST_DAYS = 60;

/**
 * The other days, from `from` on, that the page has the artist on in this city, and in this house if it is known: where a
 * concert that isn't on its day any more may have moved to. YYYY-MM-DD, in order.
 */
export function otherDays(claim: Claim, page: Page, from: string): string[] {
  const cities = places(page.text, spellings(claim.cities));
  const year = Number(from.slice(0, 4));
  const near = page.days.filter((d) => anyWithin(cities, d.from - BESIDE - 100, d.to + BESIDE + 100)).flatMap((d) => d.ends.slice(0, 1));
  const days = near.flatMap(({ options, year: said }) => options.flatMap(([day, month]) => (said !== undefined ? [said] : [year, year + 1, year + 2])
    .map((y) => `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)));
  const known = claim.venue && !noVenue(claim.venue);
  return [...new Set([...days, ...page.events.flatMap((e) => e.start ?? [])])].filter((day) => day >= from && day !== claim.day && parseDayKey(day) !== null).sort().slice(0, MOST_DAYS).filter((day) => {
    const finding = check({ ...claim, day, lastDay: undefined }, page);
    return finding.kind === 'confirmed' && (finding.said.venue || !known);
  });
}

export function check(claim: Claim, page: Page): Finding {
  const { text, parts, days } = page;
  const cityNames = spellings(claim.cities);
  // Rock am Ring is "at the Nürburgring", in Nürburg: a venue with the city's name in it says the city
  const cityOf = (venue: string) => cityNames.some((c) => fold(c).length >= 5 && fold(venue).includes(fold(c)));
  const cities = places(text, claim.venue && cityOf(claim.venue) ? [...cityNames, claim.venue] : cityNames);

  /** The part around a name that is a row by its element or by its one date, unless it holds all of `near` before. */
  const rowOf = (p: Place, near: Place): Place => {
    let part = page.partAt(p.from);
    for (let up = parts[part].up; up >= 0 && !ROWS.has(parts[part].tag) && (parts[part].from > near.from || parts[part].to < near.to); up = parts[part].up) {
      if (anyWithin(days, parts[part].from, parts[part].to) && !isOneWithin(days, parts[up].from, parts[up].to)) break;
      part = up;
    }
    return parts[part];
  };
  const names = [claim.artist, ...claim.names ?? []];
  const longerNames = claim.longerNames ?? [];
  const namedIn = (t: string): Place[] => {
    const longer = places(t, longerNames);
    return places(t, names).filter((p) => {
      for (let i = firstFrom(longer, p.from + 1) - 1; i >= 0 && i > firstFrom(longer, p.from + 1) - 8; i--) if (longer[i].to >= p.to) return false;
      const near = { from: Math.max(0, p.from - 40), to: p.to + 25 };
      const row = t === text ? rowOf(p, near) : near;
      return !TRIBUTE.test(t.slice(Math.max(near.from, row.from), Math.min(near.to, row.to)));
    });
  };
  const artists = namedIn(text);

  /** The innermost part that holds all of it. */
  const around = (from: number, to: number): number => {
    let part = page.partAt(from);
    while (parts[part].up >= 0 && (parts[part].from > from || parts[part].to < to)) part = parts[part].up;
    return part;
  };
  const holds = (part: number, p: Place) => parts[part].from <= p.from && parts[part].to >= p.to;
  /** The outermost of them: they don't overlap. */
  const outermost = (list: Place[]): Place[] => {
    const all: Place[] = [];
    for (const p of list) if (p.to > p.from && p.from >= (all[all.length - 1]?.to ?? 0)) all.push(p);
    return all;
  };
  const asides = outermost(parts.filter((p) => ASIDE.has(p.tag)));
  const isAside = (p: Place): boolean => (asides[firstFrom(asides, p.from + 1) - 1]?.to ?? -1) >= p.to;
  /** A piece of the text without them, unless the date is in one, too. */
  const matter = (piece: Place, date: Place): string => {
    if (isAside(date)) return text.slice(piece.from, piece.to);
    let said = '';
    let at = piece.from;
    for (let i = Math.max(0, firstFrom(asides, piece.from) - 1); i < asides.length && asides[i].from < piece.to; i++) {
      if (asides[i].to <= at) continue;
      said += text.slice(at, asides[i].from);
      at = asides[i].to;
    }
    return at < piece.to ? said + text.slice(at, piece.to) : said;
  };
  const large = outermost(page.headings.filter((h) => h.level === 1));
  /** In what the page calls itself. */
  const inTitle = (p: Place) => p.to <= page.titleTo || (large[firstFrom(large, p.from + 1) - 1]?.to ?? -1) >= p.to;

  // ---- which year a date without one means
  const year = Number(claim.day.slice(0, 4));
  const yearsIn = (t: string) => [...t.matchAll(/(?<!\d)(20[2-5]\d)(?:\s?[/–-]\s?(?:20)?([2-5]\d))?(?!\d)/g)].flatMap((m) => [Number(m[1]), ...(m[2] ? [2000 + Number(m[2])] : [])]);
  const inHeading = (h: Place) => text.slice(h.from, Math.min(h.to, h.from + HEADING));
  const title = [text.slice(0, Math.min(page.titleTo, HEADING)), ...large.slice(0, 20).map(inHeading)].join('\n');
  const titleYears = yearsIn(title);
  /** The year of the part of the page a date stands in: "Tour 2026" above it, else the page's title. */
  const yearsAbove = (at: number): number[] => {
    let level = 7;
    for (let i = firstFrom(page.headings, at) - 1, seen = 0; i >= 0 && level > 1 && seen < 100; i--, seen++) {
      const heading = page.headings[i];
      if (heading.level >= level) continue;
      level = heading.level;
      const years = yearsIn(inHeading(heading));
      if (years.length) return years;
    }
    return titleYears;
  };
  const [, month, dayOfMonth] = claim.day.split('-').map(Number);
  const weekday = (y: number) => new Date(Date.UTC(y, month - 1, dayOfMonth)).getUTCDay();
  const isThisYear = (d: PageDay): boolean => {
    let years = yearsAbove(d.from);
    if (!years.length && page.touched) {
      // a page of March says "12 December" and means the next one, not the one after
      const touched = Number(page.touched.slice(0, 4));
      years = [touched + (`${touched}${claim.day.slice(4)}` < page.touched ? 1 : 0)];
    }
    // "Sat 24 July" on a page of 2026, when it is a Friday: they mean 2027
    return !years.length || years.includes(year) || (!!d.weekdays && !years.some((y) => d.weekdays!.includes(weekday(y))));
  };
  const read = days.map((d) => { const is = isThatDay(d, claim.day); return is === 'yes, without a year' ? (isThisYear(d) ? 'yes' : 'other year') : is; });
  const dates: PageDay[] = days.filter((_, i) => read[i] === 'yes');
  const others: PageDay[] = days.filter((_, i) => read[i] !== 'yes');
  const hasOther = (part: number) => anyWithin(others, parts[part].from, parts[part].to);

  // ---- where the artist is named
  const joined = names.map((n) => wordsOf(fold(n)).join('')).filter((n) => n.length >= 3);
  const host = new URL(page.url).hostname.toLowerCase().split('.').slice(0, -1).map((h) => h.replace(/[^a-z0-9]/g, ''));
  const bare = (h: string) => h.replace(/^the(?=.{3})/, '');
  const isOwnSite = joined.some((name) => host.some((h) => bare(h).startsWith(bare(name)) && /^(?:official|band|music|metal|rock|hq|online|live|tour|site|world|church|uk|us|de)*$/.test(bare(h).slice(bare(name).length))));
  const isInTitle = artists.some(inTitle);
  /**
   * How a row is built, by its elements: from this part of it up to the largest that has no second date.
   * A paragraph or a line alone is no row: "Iron Vale release their album on 12 February" stands above the dates.
   */
  const shapesOf = (row: number): string[] => {
    const shapes: string[] = [];
    for (let i = row, seen = 0; i >= 0 && seen < 12 && parts[i].to - parts[i].from <= ROW && isOneWithin(days, parts[i].from, parts[i].to); i = parts[i].up, seen++) {
      const tags = [parts[i].tag];
      for (let k = i + 1; k < parts.length && k < i + 40 && parts[k].from < parts[i].to; k++) tags.push(parts[k].tag);
      if (tags.length > 1 || (ROWS.has(tags[0]) && tags[0] !== '#line')) shapes.push(tags.join(' '));
    }
    return shapes;
  };
  /** Named beside these dates, each in a row of its own. */
  const rowsWithName = new Set<PageDay>();
  const shapesWithName = new Set<string>();
  for (const a of artists.slice(0, MOST)) {
    for (let i = page.partAt(a.from); i >= 0; i = parts[i].up) {
      const inside = within(days, parts[i].from, Math.min(parts[i].to, parts[i].from + 2 * ROW));
      if (!inside.length) continue;
      if (inside.length === 1 && parts[i].to - parts[i].from <= ROW) {
        rowsWithName.add(inside[0]);
        for (const shape of shapesOf(i)) shapesWithName.add(shape);
      }
      break;
    }
  }
  /** The page is the artist's, so its dates are, too: unless its rows name who plays, and this one names somebody else. */
  const named = [...rowsWithName].filter((d) => !dates.includes(d)).length;
  const isTheirs = (isOwnSite || isInTitle) && (named < 2 || named * 2 < others.length);
  /** Another row that is built like this one names the artist, and this one doesn't: a shop's other concerts. */
  const isSomebodyElses = (row: number): boolean => !isOwnSite && shapesWithName.size > 0 && shapesOf(row).some((shape) => shapesWithName.has(shape));

  /**
   * On a page without rows the dates and cities stand in one long line. Whose is what stands between two dates?
   * In "12.03. Berlin 13.03. Hamburg" the first one's, in "Berlin 12.03. Hamburg 13.03." the second's.
   */
  const isClose = (gap: string) => !/[,;|*&+]/.test(gap) && !word('and|und|et|y|e|i|ve').test(gap) && wordsOf(gap).length <= (gap.includes('/') ? 0 : 1); // fold() makes "•" and "·" into "*"
  const belongs = (date: PageDay, thing: Place): boolean => {
    const isAfter = thing.from >= date.to;
    if (isAfter ? anyWithin(others, date.to, thing.from) : anyWithin(others, thing.to, date.from)) return false;
    const mine = isAfter ? text.slice(date.to, thing.from) : text.slice(thing.to, date.from);
    const inner = around(Math.min(date.from, thing.from), Math.max(date.to, thing.to));
    if ((date.to <= page.titleTo) !== (thing.to <= page.titleTo)) return false;
    if (SENTENCE_ENDS.test(mine) || (isAfter && FOLLOWS.test(mine))) return false;
    if (!hasOther(inner)) return true; // a row of its own
    if (GOES_ON.test(mine)) return false;
    const rival = isAfter ? others[firstFrom(others, thing.to)] : others[firstFrom(others, thing.from) - 1];
    const isRival = !!rival && holds(inner, rival);
    if (isRival && !holds(around(Math.min(thing.from, rival.from), Math.max(thing.to, rival.to)), date)) return false; // it shares a smaller part with the other date
    const neighbour = isAfter ? others[firstFrom(others, date.from) - 1] : others[firstFrom(others, date.to)];
    if (!isRival && neighbour && holds(inner, neighbour) && !holds(around(Math.min(date.from, neighbour.from), Math.max(date.to, neighbour.to)), thing)) return false; // it stands outside the list of dates
    const first = days[firstFrom(days, parts[inner].from)];
    const last = days[firstFrom(days, parts[inner].to) - 1];
    const says = (from: number, to: number) => /\p{L}{2}/u.test(text.slice(from, Math.min(to, from + ROW)).replace(BUTTONS, ''));
    const before = says(parts[inner].from, first.from);
    const behind = says(last.to, parts[inner].to);
    if (before !== behind) return isAfter === behind;
    const other = !isRival ? '' : isAfter ? text.slice(thing.to, rival.from) : text.slice(rival.to, thing.from);
    return isAfter ? isClose(mine) || !isRival || !isClose(other) : isClose(mine) && (!isRival || !isClose(other));
  };

  /** One of several names in a row or a list, not "with musicians from Alcest" in what is told about somebody else. */
  const isListed = (p: Place): boolean => {
    const own = page.partAt(p.from);
    /** The text goes on in the part around the name: the name is a link inside a sentence. */
    const goesOn = (at: number) => { const next = page.partAt(at); for (let i = own; i >= 0; i = parts[i].up) if (i === next) return true; return false; };
    const before = text.slice(Math.max(0, p.from - 12), p.from);
    const after = text.slice(p.to, p.to + 12);
    const starts = p.from === 0 || (before.endsWith('\n') && !goesOn(p.from - 2)) || /(?:^|[,;:•|*/&+·–—-]|(?<!\p{L})(?:and|und|et|y|e|i|with|mit|avec))\s*$/u.test(before);
    const ends = p.to >= text.length || (after.startsWith('\n') && !goesOn(p.to + 1)) || /^\s*(?:[,;•|*/&+·–—(.-]|(?:and|und|et|y|e|i)(?!\p{L}))/u.test(after);
    return starts && ends;
  };

  // ---- the events the page describes for machines
  const isIn = (t: string) => namedIn(t).length > 0;
  const isOnDay = (e: PageEvent) => (e.start ? e.start === claim.day : e.days.length === 1 && isThatDay(e.days[0], claim.day) === 'yes');
  const onDay = page.events.filter(isOnDay);
  const there = onDay.filter((e) => places(e.place, cityNames).length > 0);
  const event = there.find((e) => isIn(e.name) || e.performers.some(isIn)) ?? (isTheirs ? there.find((e) => !e.performers.length) : undefined);

  /** The page is about one event, this one, and not about a tour: whoever it lists plays there. */
  const isSingle = !TOUR.test(title) && ((dates.some(inTitle) && cities.some(inTitle)) || (there.length > 0 && page.events.every((e) => there.includes(e))));
  const daysOfMatter = days.filter((d) => !isAside(d));
  /** Named, but not at other dates only, and not in what stands beside the matter of the page. */
  const isFree = (p: Place): boolean => {
    if (isAside(p)) return false;
    for (let i = page.partAt(p.from); i >= 0; i = parts[i].up) {
      if (anyWithin(daysOfMatter, parts[i].from, parts[i].to)) return anyWithin(dates, parts[i].from, parts[i].to);
    }
    return true;
  };
  /** The city in a row with one other day alone: "7-16 January: Dublin, Glasgow, London" above, "14 January London" below. */
  const isOnAnotherDay = dates.some((d) => d.ends.length > 1) && dates.some((d) => d.ends.length === 1)
    && cities.slice(0, MOST).some((c) => within(others, c.from - BESIDE, c.to + BESIDE).some((o) => { const part = around(Math.min(o.from, c.from), Math.max(o.to, c.to)); return o.ends.length === 1 && isOneWithin(days, parts[part].from, parts[part].to); }));

  const isThere = isSingle && artists.slice(0, MOST).some((a) => isFree(a) && isListed(a));

  /** What the row says, or without rows what belongs to the date. */
  let region: string | undefined;
  /** Without rows: only what belongs to the date is said of it. */
  let line: { date: PageDay; mine: Place } | undefined;
  let row = -1;
  /** The row that says cancelled names the artist, too. */
  let isTheirsOff = false;
  let missing: Missing = dates.length ? (cities.length ? 'not beside' : 'city') : onDay.length ? (there.length ? 'artist not beside' : 'city') : read.includes('other year') ? 'another year' : 'day';
  for (const date of dates.slice(0, 500)) {
    const nearby = cities.slice(Math.max(0, firstFrom(cities, date.from - BESIDE - 100)), firstFrom(cities, date.to + BESIDE + 1));
    const city = nearby.filter((c) => apart(date, c) <= BESIDE && belongs(date, c)).sort((a, b) => apart(date, a) - apart(date, b))[0];
    if (!city) continue;
    if (date.ends.length > 1 && isOnAnotherDay) continue;
    // the row: as large as it can be without another date in it
    let part = around(Math.min(date.from, city.from), Math.max(date.to, city.to));
    const isRow = !hasOther(part);
    const smallest = part;
    let mine: Place;
    if (isRow) {
      while (parts[part].up >= 0 && parts[parts[part].up].to - parts[parts[part].up].from <= ROW && !hasOther(parts[part].up)) part = parts[part].up;
      mine = parts[part];
    } else if (city.from >= date.to) {
      mine = { from: date.from, to: Math.min(parts[part].to, others[firstFrom(others, date.to)]?.from ?? Infinity) };
    } else {
      mine = { from: Math.max(parts[part].from, others[firstFrom(others, date.from) - 1]?.to ?? 0), to: date.to };
    }
    const isOutside = (p: Place) => isAside(p) && !isAside(date);
    const isBeside = isRow
      ? within(artists, mine.from, mine.to).some((a) => !isOutside(a) && (apart(date, a) <= BESIDE || isListed(a)))
      : within(artists, Math.min(mine.from, date.from - 2 * BESIDE), Math.max(mine.to, date.to + 2 * BESIDE)).some((a) => !isOutside(a) && belongs(date, a));
    if (!isBeside && !isThere && (!isTheirs || (isRow && isSomebodyElses(smallest)))) {
      if (missing !== 'cancelled') missing = 'artist not beside';
      continue;
    }
    const says = matter({ from: mine.from, to: Math.min(mine.to, mine.from + ROW) }, date);
    const next = others[firstFrom(others, date.to)];
    const isNew = NEW_DAY.test(text.slice(Math.max(0, date.from - 60), date.from));
    if (isOff(says, isNew) || (next && next.from - date.to < 80 && MOVED_TO.test(text.slice(date.to, next.from)))) { missing = 'cancelled'; isTheirsOff ||= isBeside; continue; }
    region = matter(mine, date);
    line = isRow ? undefined : { date, mine };
    row = isRow ? part : -1;
    if (isBeside) break; // the best there is; else a later date may have the name beside it
  }

  const isRowOff = region === undefined && missing === 'cancelled' && (!event || isTheirsOff);
  if (event?.cancelled || isRowOff || (isSingle && (event || region !== undefined) && isOff(title, true))) return { kind: 'not there', missing: 'cancelled' };
  if (!event && region === undefined) {
    const isNamed = artists.length > 0 || isOwnSite || page.events.some((e) => isIn(e.name) || e.performers.some(isIn));
    return { kind: 'not there', missing: ['not beside', 'city', 'artist not beside'].includes(missing) && !isNamed ? 'artist' : missing };
  }

  // ---- what else of the claim the page says
  const scopes = [line ? undefined : region, event && [event.name, event.place, ...event.performers].join(' | ')].filter((t): t is string => !!t);
  const inRow = (value: string): boolean => {
    const words = wordsOf(fold(value));
    if (line && within(places(text, [value]), line.mine.from, line.mine.to).some((p) => belongs(line!.date, p))) return true;
    return words.length > 0 && scopes.some((t) => { const all = wordsOf(t); const set = new Set(all); return words.every((w) => set.has(w)) || all.join('').includes(words.join('')); });
  };
  const isSaid = (value: string): boolean => inRow(value) || places(text, [value]).some((p) => inTitle(p) || (isSingle && isFree(p)));
  const last = claim.lastDay && claim.lastDay !== claim.day ? claim.lastDay : undefined;
  return {
    kind: 'confirmed',
    said: {
      lastDay: !!last && (event?.end === last || dates.some((d) => d.ends.length > 1 && isThatDay(d, last).startsWith('yes'))),
      venue: !!claim.venue && !noVenue(claim.venue) && isSaid(claim.venue),
      eventName: !!claim.eventName && isSaid(claim.eventName),
      lineup: (claim.lineup ?? []).filter((who) => inRow(who) || places(text, [who]).some((p) => inTitle(p) || (isSingle && isFree(p) && isListed(p)))),
    },
    ticketUrl: ticketUrl(page, event, row, isSingle, isOwnSite),
  };
}

/** What stands beside every date and belongs to none more than to another. */
const BUTTONS = /(?<!\p{L})(?:tickets?|tix|buy|info|more|karten|billets?|entradas|biglietti|bilety?|vstupenky|sold out|ausverkauft|complet)(?!\p{L})/gu;
const TICKETS = word('tickets?|tix|buy|karten|billets?|billetterie|reserver|entradas|biglietti|bilet\\p{L}*|vstupenk[aiy]|jegy\\p{L}*|satin al');

/** Only of this concert's own row: the link nearest to a date is often the next city's. It is never opened here. */
function ticketUrl(page: Page, event: PageEvent | undefined, row: number, isSingle: boolean, isOwnSite: boolean): string | undefined {
  const usable = (href: string | undefined): URL | undefined => {
    try {
      const url = new URL(href ?? '', page.url);
      return href && url.protocol === 'https:' && !url.username && !url.password && !isNotForTickets(url.hostname) ? url : undefined;
    } catch {
      return undefined;
    }
  };
  for (const offer of event?.offers ?? []) { const url = usable(offer); if (url) return url.href; }
  if (row >= 0) {
    const { from, to } = page.parts[row];
    const here = siteOf(new URL(page.url).hostname).site;
    /** A list of concerts leads to its own page about this one, which isn't a shop. */
    const isUseful = (url: URL) => isSingle || isOwnSite || siteOf(url.hostname).site !== here;
    const links = page.parts.filter((p) => p.tag === 'a' && p.href && p.from >= from && p.to <= to && p.to > p.from).flatMap((p) => { const url = usable(p.href); return url ? [{ url, text: page.text.slice(p.from, p.to) }] : []; });
    const link = links.find((l) => isShop(l.url.hostname)) ?? links.find((l) => TICKETS.test(l.text) && isUseful(l.url));
    if (link) return link.url.href;
  }
  const self = usable(page.url);
  return self && isShop(self.hostname) && (isSingle || event) ? self.href : undefined;
}
