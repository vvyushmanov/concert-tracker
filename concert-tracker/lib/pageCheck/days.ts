/**
 * The days a text names, in the ways and languages of the pages about concerts: "12.03.2027", "3/12/27",
 * "Fri 12 March", "28.-31. Juli", "12 марта". The text is folded already (lib/sameShow.ts): lower case, Latin.
 *
 * It reads word by word with a table, not with one large pattern: a page from outside can't make it slow.
 */
import words from './calendarWords.json';

const MONTHS = new Map<string, number[]>(Object.entries(words.months));
const WEEKDAYS = new Map<string, number[]>(Object.entries(words.weekdays));

interface End {
  /** Day and month. More than one where the page doesn't say which is which: "3/4", or a month's name that two languages use for different months. */
  options: [day: number, month: number][];
  year?: number;
}
/** One place where a day stands, or several of one event: "28-31 July". Only the days that are named, not those between. */
export interface PageDay {
  from: number;
  to: number;
  ends: End[];
  /** The day of the week beside the first of them, 0 is Sunday: it tells the year where the page doesn't. */
  weekdays?: number[];
}

interface Token { word: string; n: number; from: number; to: number }

const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isDay = (d: number, m: number) => m >= 1 && m <= 12 && d >= 1 && d <= DAYS_IN[m - 1];
/** Between the parts of one date. */
const NEAR = /^[\s.,\-–/|'’()]{0,4}$/;
const RANGE = /^\.?\s?[-–—&+/]\s?$/;
const AND = new Set(['und', 'and', 'bis', 'to', 'till', 'until', 'et', 'au', 'y', 'e', 'i', 'al', 'do', 'ile', 'en', 'och', 'og', 'po']);
/** "12th of March", "1er mars", "12 de marzo". */
const FILLER = new Set(['st', 'nd', 'rd', 'th', 'er', 'eme', 'e', 'of', 'de', 'den', 'di', 'd', 'the', 'go', 'ta', 'a', 'o']);
/** What "27.10" costs. fold() has made "€" into "eur" and "£" into "ps". */
const MONEY = 'eur|ps|gbp|usd|chf|pln|zl|czk|kc|huf|ron|lei|sek|nok|dkk|kr|try|tl|lv|bgn|rsd|gel|amd|kzt';
const NOT_A_DAY_AFTER = new RegExp(`^\\s?(?:uhr|hrs|\\$|%|:\\d|(?:h|pm|am|km|${MONEY})(?!\\p{L}))`, 'u');
const NOT_A_DAY_BEFORE = new RegExp(`(?:[$:] ?|(?<!\\p{L})(?:(?:um|at|kl\\.?) |(?:${MONEY}) ?))$`, 'u'); // in the same line: a row can end with its price
/** "€" in an element of its own, and the number in the next. Not "25 €" at the end of a row, with the next row's day behind it. */
const NOT_A_DAY_BELOW = new RegExp(`(?<!(?<![\\d.:/-])(?!20[23]\\d)\\d{1,5}(?:[.,]\\d{2})?[\\s,–-]{0,4})(?:\\$|(?<!\\p{L})(?:${MONEY}))\\n$`, 'u');

/** Does the page write 12/03 or 03/12? Told by the dates that can only be one of them. */
function slashOrder(text: string): 'day first' | 'month first' | undefined {
  let day = 0;
  let month = 0;
  for (const [, a, b] of text.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d])/g)) {
    if (+a > 12 && isDay(+a, +b)) day++;
    if (+b > 12 && isDay(+b, +a)) month++;
  }
  return day && !month ? 'day first' : month && !day ? 'month first' : undefined;
}

/** Does the page write "March 14" or "14 March"? Only asked for "Santana 27 March 18", which can be read both ways. */
function isMonthFirst(tokens: Token[]): boolean {
  let first = 0;
  let last = 0;
  const isShort = (t?: Token) => !!t && t.word.length <= 2 && t.n >= 1 && t.n <= 31;
  for (const [i, { word }] of tokens.entries()) {
    if (!MONTHS.has(word)) continue;
    if (isShort(tokens[i + 1]) && !isShort(tokens[i - 1])) first++;
    if (isShort(tokens[i - 1]) && !isShort(tokens[i + 1])) last++;
  }
  return first > last;
}

/** Between day and town. fold() has made "–" into "-" and "—" into "--". */
const SIGN = '(?:--|[-|])';
/** A line that is a month's name, with its year or without. Or a day of the week. */
const HEADING = /^[^\p{L}\p{N}]*(\p{L}+)[^\p{L}\p{N}]*(20\d\d)?[^\p{L}\p{N}]*$/u;
/** "29 – Dublin", "29. Dublin", "3 & 4: Dublin", "Sat 31", but not "4-day pass". The sign may be in an element of its own, and so in the next line. */
const LEADS = new RegExp(`^(?:(\\p{L}{2,12})[.,]?[^\\S\\n])?(\\d{1,2})(?!\\d)(?:\\s?[-&+/]\\s?(\\d{1,2})(?!\\d))?(?:st|nd|rd|th)?(?:(\\.?(?:\\s${SIGN}\\s?|${SIGN}\\s|\\s?:\\s)|\\.\\s)\\p{L}|\\.?(?:\\s|$))`, 'u');
/** "Dublin – 29", but not "Doors: 19" */
const ENDS = new RegExp(`^\\p{L}.*(?:\\s${SIGN}\\s?|(?<!\\d)${SIGN}\\s)(\\d{1,2})(?:st|nd|rd|th|\\.)?$`, 'u');
/** The word behind a number. */
const BEHIND = /^(?:st|nd|rd|th)?[^\p{L}\d]{0,5}(\p{L}+)/u;
const IS_MONEY = new RegExp(`^(?:${MONEY})$`);
/** "JUN" and "20" below it are one date: a calendar sheet, no list. */
const SHEET = /^\d{1,2}(?:\n|$)/;
/** Lines between two rows of one list. */
const APART = 12;

interface Row {
  at: number; to: number; days: number[]; months: number[]; year?: number; hasSign: boolean;
  /** Of the day of the week beside the number, or in the line above it: there "FR" may be France. */
  weekdays?: number[]; isAbove: boolean; isRight: boolean; isWrong: boolean;
  /** Where that word stands, if it is a month's, too: "MAR". */
  tuesdayAt?: number;
}
interface Section { line: number; at: number; months: number[]; year?: number; rows: [leads: Row[], ends: Row[]]; last: [number, number]; ownPlaces: Set<number> }

/**
 * Lists with the month as a heading and only the day in each line, as music news have them: "MARCH", "29 – Dublin",
 * "31 – Glasgow", "APRIL", … (#378). A number is a day there only as one of several that go up, or when the day of the
 * week beside it is right. And only where no whole date stands between them (`dates`): that is another kind of page.
 */
function listsByMonth(text: string, dates: PageDay[]): { rows: Row[]; ownPlaces: Set<number> }[] {
  const lines: { from: number; to: number; words: string; name?: string; nameAt: number; year?: number }[] = [];
  for (let from = 0; from < text.length;) {
    const end = text.indexOf('\n', from);
    const to = end < 0 ? text.length : end;
    const words = text.slice(from, Math.min(to, from + 200));
    const alone = to - from <= 40 ? HEADING.exec(words) : null;
    lines.push({ from, to, words, name: alone?.[1], nameAt: from + (alone ? words.indexOf(alone[1]) : 0), year: alone?.[2] ? Number(alone[2]) : undefined });
    from = to + 1;
  }
  /** Lines that could be rows, with the word for a day of the week in the line or in the one above it. */
  const leads = new Map<number, { lead: RegExpExecArray; label?: string }>();
  for (const [i, { from }] of lines.entries()) {
    const lead = LEADS.exec(text.slice(from, from + 60));
    const above = lead && i > 0 && lines[i - 1].year === undefined ? lines[i - 1].name : undefined;
    const label = lead?.[1] ?? (above !== undefined && WEEKDAYS.has(above) ? above : undefined);
    if (lead && (lead[4] || label) && (!lead[1] || WEEKDAYS.has(lead[1]))) leads.set(i, { lead, label });
  }
  /** Has the next row, up or down the page, a day of the week for sure? */
  const hasWeekday = (line: number, step: 1 | -1) => {
    let left = APART;
    for (let i = line + step; left > 0 && i >= 0 && i < lines.length; i += step, left--) {
      const label = leads.get(i)?.label;
      if (label !== undefined && MONTHS.has(label)) left = APART;
      else if (leads.has(i)) return label !== undefined;
    }
    return false;
  };
  /** "MAR" is a Tuesday, too, and "SUB" a Saturday: in a list whose other rows have days of the week, when the number goes on there. */
  const isWeekday = (line: number, { rows: [rows] }: Section) => {
    const row = leads.get(line);
    return !!row?.label && WEEKDAYS.has(row.label) && Number(row.lead[2]) >= (rows.at(-1)?.days[0] ?? 1) && (hasWeekday(line, -1) || hasWeekday(line, 1));
  };

  const sections: Section[] = [];
  let section: Section | undefined;
  for (const [i, { from, to, words, name, nameAt, year }] of lines.entries()) {
    const months = name === undefined ? undefined : MONTHS.get(name);
    if (months && !(section && year === undefined && WEEKDAYS.has(name!) && isWeekday(i + 1, section))) {
      sections.push(section = { line: i, at: nameAt, months, year, rows: [[], []], last: [i, i], ownPlaces: new Set([nameAt]) });
      continue;
    }
    if (!section) continue;
    const { rows, last, ownPlaces } = section;
    if (i === last[0] + 1 && rows[0].length === 0 && SHEET.test(text.slice(from, from + 3)) && !leads.get(i)?.lead[4]) { section = undefined; continue; }
    const { lead, label } = leads.get(i) ?? {};
    const ending = lead || to - from > 200 || LEADS.test(text.slice(from, from + 60)) ? null : ENDS.exec(words);
    // "Mar 12" is a date, if it isn't a Tuesday
    if (lead ? lead[1] && MONTHS.has(lead[1]) && !isWeekday(i, section) : !ending) continue;
    const isAbove = !!lead && !lead[1] && !!label && i - 1 > section.line;
    const weekdays = isAbove || lead?.[1] ? WEEKDAYS.get(label!) : undefined;
    const hasSign = !lead || !!lead[4];
    if (!hasSign && !weekdays) continue;
    const at = lead ? from + lead[0].indexOf(lead[2], lead[1]?.length ?? 0) : from + words.lastIndexOf(ending![1]);
    const end = lead?.[3] ? text.indexOf(lead[3], at + lead[2].length) + lead[3].length : at + (lead?.[2] ?? ending![1]).length;
    const behind = lead ? BEHIND.exec(text.slice(end, end + 30)) : null;
    if (behind && hasSign && IS_MONEY.test(behind[1])) continue;
    // "Fri 12 March" is a whole date, and so is "12" with "MAR" below it, unless that is where the next month of a list begins
    if (behind && MONTHS.has(behind[1]) && (!behind[0].includes('\n') || rows[0].length === 0)) continue;
    const days = lead ? [lead[2], lead[3]].filter(Boolean).map(Number) : [Number(ending![1])];
    const inMonth = section.months.filter((m) => days.every((d) => isDay(d, m)));
    if (!inMonth.length || (days[1] ?? 32) <= days[0]) continue;
    const { year: y } = section;
    const isRight = !!weekdays && y !== undefined && inMonth.some((m) => weekdays.includes(new Date(Date.UTC(y, m - 1, days[0])).getUTCDay()));
    const isWrong = !!weekdays && y !== undefined && !isRight;
    const form = lead ? 0 : 1;
    if ((isWrong && !isAbove) || (!isRight && (days[0] < (rows[form].at(-1)?.days.at(-1) ?? 0) || i - last[form] > APART))) continue;
    const labelAt = isAbove ? lines[i - 1].nameAt : from;
    rows[form].push({ at, to: end, days, months: inMonth, year: y, hasSign, weekdays, isAbove, isRight, isWrong, ...(weekdays && MONTHS.has(label!) && { tuesdayAt: labelAt }) });
    last[form] = i;
    ownPlaces.add(at);
    if (lead) ownPlaces.add(labelAt);
  }

  // The page writes all of them in one way
  const count = (form: 0 | 1) => sections.reduce((n, s) => n + s.rows[form].length, 0);
  const form = count(1) > count(0) ? 1 : 0;
  const lists = sections.map((s) => {
    // What stands above some of the rows only is no day of the week
    const areWeekdays = s.rows[form].every((r) => !r.hasSign || r.weekdays);
    return { ...s, rows: s.rows[form].flatMap((r): Row[] => {
      if (!r.isAbove || r.isRight) return [r];
      if (areWeekdays || !r.hasSign) return r.isWrong ? [] : [r];
      return [{ ...r, weekdays: undefined }];
    }) };
  });

  // What datesIn() has made of the same lines goes. But a whole date among the rows says that this is no such list
  const isInLine = (at: number) => /[\p{L}\p{N}]/u.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at));
  const isNone = new Set<number>();
  let k = -1;
  for (const { from, to } of dates) {
    while (k + 1 < lists.length && lists[k + 1].at <= from) k++;
    const [s, below] = [lists[k], lists[k + 1]];
    if (s?.at === from) continue; // the heading and the first number below it
    if (below && below.at < to) {
      // "12" with "MAR" below it is a date, too. But not the last row of the month before, nor "The O2", nor "FR", "MAY", "4"
      const isLine = isInLine(from);
      if (isLine) s?.ownPlaces.add(from);
      if (isLine || s?.ownPlaces.has(from) || below.rows.some((r) => r.at < to)) below.ownPlaces.add(from);
      else isNone.add(k + 1);
    } else if (s?.rows.some((r) => r.tuesdayAt !== undefined && r.tuesdayAt >= from && r.tuesdayAt < to)) s.ownPlaces.add(from);
    else if (from <= (s?.rows.at(-1)?.at ?? -1)) isNone.add(k);
  }
  const alone = lists.filter((_, n) => !isNone.has(n));
  // One month at least has several
  const isList = alone.some((s) => s.rows.length > 1);
  return alone.map((s) => ({ rows: isList ? s.rows : s.rows.filter((r) => r.isRight), ownPlaces: s.ownPlaces })).filter((s) => s.rows.length > 0);
}

/** The days a page names, in the order they stand there. */
export function findDays(text: string): PageDay[] {
  const dates = datesIn(text);
  const lists = listsByMonth(text, dates);
  if (lists.length === 0) return dates;
  const own = new Set(lists.flatMap((s) => [...s.ownPlaces]));
  const listed = lists.flatMap((s) => s.rows).map(({ at, to, days, months, year, weekdays }): PageDay => ({
    from: at, to, ends: days.map((d) => ({ options: months.map((m) => [d, m]), year })), ...(weekdays && { weekdays }),
  }));
  return [...dates.filter((d) => !own.has(d.from)), ...listed].sort((a, b) => a.from - b.from);
}

/** Those that are written out: a day and its month, one beside the other. */
function datesIn(text: string): PageDay[] {
  const tokens: Token[] = [];
  for (const m of text.matchAll(/\d+|\p{L}+/gu)) tokens.push({ word: m[0], n: /^\d/.test(m[0]) && m[0].length <= 4 ? Number(m[0]) : NaN, from: m.index, to: m.index + m[0].length });
  const order = slashOrder(text);
  const monthsLead = isMonthFirst(tokens);
  /** What stands between a token and the next one. */
  const gap = (i: number) => (i >= 0 && i + 1 < tokens.length ? text.slice(tokens[i].to, Math.min(tokens[i + 1].from, tokens[i].to + 12)) : '\n\n\n\n\n');
  const isShort = (i: number) => i < tokens.length && tokens[i].word.length <= 2 && tokens[i].n >= 1 && tokens[i].n <= 31;
  const isYear = (i: number) => i < tokens.length && tokens[i].word.length === 4 && tokens[i].n >= 2000 && tokens[i].n < 2100;
  const monthsAt = (i: number) => (i < tokens.length ? MONTHS.get(tokens[i].word) : undefined);
  /** A year right after what ends with token i. */
  const yearAfter = (i: number) => (NEAR.test(gap(i)) && isYear(i + 1) ? tokens[i + 1].n : undefined);

  /** "Fr." and "Sa," are days; "Paris (FR)" and "Lisbon PT" aren't: two letters need a sign behind them, or a line of their own. */
  const isWeekday = (i: number) => WEEKDAYS.has(tokens[i]?.word) && (tokens[i].word.length > 2 || (/^[.,]/.test(gap(i)) || tokens[i].from === 0 || text[tokens[i].from - 1] === '\n') && !/^\s?\)/.test(gap(i)));

  type Found = { ends: End[]; last: number };

  /** A date that begins with its day (or is written in numbers alone), at token i. */
  function dayFirst(i: number, depth = 0): Found | undefined {
    if (isYear(i)) { // 2027-03-12, 2027. 3. 12.
      const between = gap(i).trim();
      if (/^[./-]$/.test(between) && gap(i + 1).trim() === between && isShort(i + 1) && isShort(i + 2) && isDay(tokens[i + 2].n, tokens[i + 1].n)) {
        return { ends: [{ options: [[tokens[i + 2].n, tokens[i + 1].n]], year: tokens[i].n }], last: i + 2 };
      }
      return undefined;
    }
    if (!isShort(i)) return undefined;
    const d = tokens[i].n;

    // 12 March, 12th of March 2027
    let m = i + 1;
    while (m <= i + 2 && NEAR.test(gap(m - 1)) && m < tokens.length && FILLER.has(tokens[m].word) && !(monthsAt(m))) m++;
    const months = NEAR.test(gap(m - 1)) ? monthsAt(m)?.filter((month) => isDay(d, month)) : undefined;
    if (months?.length && !(monthsLead && m === i + 1 && NEAR.test(gap(m)) && isShort(m + 1) && !/^:\d/.test(text.slice(tokens[m + 1].to, tokens[m + 1].to + 2)))) {
      const end = m + 1 < tokens.length && /^(?:de|del|of)$/.test(tokens[m + 1].word) && gap(m) === ' ' && yearAfter(m + 1) ? m + 1 : m; // 12 de marzo de 2027
      const year = yearAfter(end);
      return { ends: [{ options: months.map((month) => [d, month]), year }], last: year ? end + 1 : m };
    }

    // 12.03.2027, 12. 3. 2027, 03/12/27, 12.03.
    const between = gap(i);
    const sign = between.trim();
    const two = NEAR.test(gap(i + 1)) && monthsAt(i + 2) && tokens[i + 1].n > d && (sign !== '.' || tokens[i + 1].n > 12); // 12/13 March, not "12.03. August Burns Red"
    if (/^\s?[./-]\s?$/.test(between) && isShort(i + 1) && !two) {
      const b = tokens[i + 1].n;
      const options: [number, number][] = [];
      if (isDay(d, b) && (d === b || sign === '.' || order !== 'month first')) options.push([d, b]);
      if (sign !== '.' && d !== b && isDay(b, d) && order !== 'day first') options.push([b, d]);
      const next = gap(i + 1);
      if (options.length && next.trim() === sign && /^\s?[./-]\s?$/.test(next)) {
        if (isYear(i + 2)) return { ends: [{ options, year: tokens[i + 2].n }], last: i + 2 };
        const short = tokens[i + 2];
        if (short.word.length === 2 && next === sign && between === sign && short.n >= 20 && short.n < 60 && !/^[:.]\d/.test(text.slice(short.to, short.to + 2))) {
          return { ends: [{ options, year: 2000 + short.n }], last: i + 2 };
        }
      }
      const tail = text.slice(tokens[i + 1].to, tokens[i + 1].to + 6);
      const alone = sign === '/' || (sign === '.' && (/^\.(?!\d)/.test(tail) || (tokens[i].word.length === 2 && tokens[i + 1].word.length === 2 && !/^\.\d/.test(tail))));
      if (options.length && alone && !NOT_A_DAY_AFTER.test(tail) && !NOT_A_DAY_BEFORE.test(text.slice(Math.max(0, tokens[i].from - 6), tokens[i].from)) && !NOT_A_DAY_BELOW.test(text.slice(Math.max(0, tokens[i].from - 20), tokens[i].from))) {
        const year = yearAfter(i + 1);
        return { ends: [{ options, year }], last: year ? i + 2 : i + 1 };
      }
    }

    // 28-31 July, 28. und 29.07.: the first has the month of what follows
    if (depth < 6) {
      let n = i + 1;
      let joined = RANGE.test(gap(i));
      if (!joined && /^[.\s]{0,3}$/.test(gap(i)) && n < tokens.length && AND.has(tokens[n].word) && /^\s$/.test(gap(n))) { joined = true; n++; }
      if (joined && n < tokens.length && WEEKDAYS.has(tokens[n].word) && NEAR.test(gap(n))) n++;
      const rest = joined && isShort(n) && tokens[n].n > d ? dayFirst(n, depth + 1) : undefined;
      if (rest) {
        const options = rest.ends[0].options.filter(([day, month]) => day === tokens[n].n && isDay(d, month)).map(([, month]): [number, number] => [d, month]);
        if (options.length) return { ends: [{ options, year: rest.ends[0].year }, ...rest.ends], last: rest.last };
      }
    }
    return undefined;
  }

  /** March 12, 2027; July 28-31; 2027. március 12. */
  function monthFirst(i: number): Found | undefined {
    let first = i;
    if (isYear(i) && /^[ .,]{0,3}$/.test(gap(i))) first = i + 1; // not "Tour 2027" and "March 12" in the line below
    const months = monthsAt(first);
    if (!months || !/^[\s.,\-/]{0,3}$/.test(gap(first)) || !isShort(first + 1) || /^:\d/.test(text.slice(tokens[first + 1].to, tokens[first + 1].to + 2))) return undefined;
    const days = [tokens[first + 1].n];
    let last = first + 1;
    if (last + 1 < tokens.length && ['st', 'nd', 'rd', 'th'].includes(tokens[last + 1].word) && /^\s?$/.test(gap(last))) last++;
    for (;;) {
      let n = last + 1;
      let joined = RANGE.test(gap(last));
      if (!joined && /^\s$/.test(gap(last)) && n < tokens.length && AND.has(tokens[n].word) && /^\s$/.test(gap(n))) { joined = true; n++; }
      if (!joined || !isShort(n) || tokens[n].n <= days[days.length - 1] || /^(?::\d|\s?[ap]m)/.test(text.slice(tokens[n].to, tokens[n].to + 3)) || (NEAR.test(gap(n)) && monthsAt(n + 1))) break;
      days.push(tokens[n].n);
      last = n;
      if (last + 1 < tokens.length && ['st', 'nd', 'rd', 'th'].includes(tokens[last + 1].word) && /^\s?$/.test(gap(last))) last++;
    }
    const before = first > i ? tokens[i].n : undefined;
    const after = before ? undefined : yearAfter(last);
    const ends = days.map((d): End => ({ options: months.filter((m) => isDay(d, m)).map((m) => [d, m]), year: before ?? after }));
    if (ends.some((e) => !e.options.length)) return undefined;
    return { ends, last: after ? last + 1 : last };
  }

  const found: PageDay[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const at = (j: number): Found | undefined => {
      const inTime = /[:\d][.:]?$/.test(text.slice(Math.max(0, tokens[j].from - 2), tokens[j].from)) && tokens[j].n >= 0; // the 30 of 21:30
      return inTime ? undefined : dayFirst(j) ?? monthFirst(j);
    };
    let start = i;
    let day: Found | undefined;
    if (isWeekday(i) && i + 1 < tokens.length) {
      // "Fri - Sun 4 - 6 June": the first is the first day's
      const next = isWeekday(i + 1) && RANGE.test(gap(i)) ? i + 2 : i + 1;
      if (next < tokens.length && NEAR.test(gap(next - 1))) day = at(next);
      if (day) start = next;
    }
    day ??= at(i);
    if (!day) continue;
    const next: PageDay = { from: tokens[i].from, to: tokens[day.last].to, ends: day.ends };
    if (start > i) next.weekdays = WEEKDAYS.get(tokens[i].word);
    else if (day.last + 1 < tokens.length && tokens[day.last + 1].word.length >= 3 && NEAR.test(gap(day.last)) && isWeekday(day.last + 1) && day.ends.length === 1) {
      next.weekdays = WEEKDAYS.get(tokens[day.last + 1].word); // "MAR 12 FRI"
    }
    // 30.06. - 03.07.2027: one event, and the first has the year of the second
    const before = found[found.length - 1];
    if (before && next.from - before.to < 12 && /^\.?\s*(?:[-–—]|bis|to|till|until|au|al|do|po)\s*$/.test(text.slice(before.to, next.from))) {
      const [a, b] = [before.ends[before.ends.length - 1], next.ends[0]];
      if (b.year && !a.year) for (const e of before.ends) e.year = Math.min(...e.options.map(([, m]) => m)) > Math.max(...b.options.map(([, m]) => m)) ? b.year - 1 : b.year;
      before.ends.push(...next.ends);
      before.to = next.to;
    } else found.push(next);
    i = day.last;
  }
  return found;
}

/** Is it this day (YYYY-MM-DD)? `other year`: the day and the month, but not the year, or not the day of the week it has then. */
export function isThatDay(at: PageDay, day: string): 'yes' | 'yes, without a year' | 'other year' | 'no' {
  const [y, m, d] = day.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  let answer: ReturnType<typeof isThatDay> = 'no';
  for (const [i, { options, year }] of at.ends.entries()) {
    if (!options.some(([day2, month]) => day2 === d && month === m)) continue;
    if (year === y) return 'yes';
    const other = year !== undefined || (i === 0 && at.weekdays && !at.weekdays.includes(weekday));
    if (!other) answer = 'yes, without a year';
    else if (answer === 'no') answer = 'other year';
  }
  return answer;
}
