/**
 * A page as the check reads it (#347): one long text, folded (lib/sameShow.ts), and which part of it each
 * element holds. So "beside each other" can mean "in one row of the page", and not only "a few letters apart".
 *
 * What a page says is somebody else's text: it is searched for the words of a claim, and nothing of it is
 * shown, stored or run. The walk uses no recursion: a page can be nested deeper than the stack allows.
 */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5';
import { fold } from '@/lib/sameShow';
import { findDays, type PageDay } from './days';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

export interface Part {
  tag: string;
  /** The part around it; -1 for the whole page. */
  up: number;
  from: number;
  to: number;
  href?: string;
}

/** An event the page describes for machines (schema.org). Names are folded, addresses are as they are. */
export interface PageEvent {
  name: string;
  /** Only of a start that isn't in the machines' own way (2027-03-12). */
  days: PageDay[];
  /** The day the machine-readable start names; undefined when it is in UTC and may be another day there. */
  start?: string;
  end?: string;
  place: string;
  performers: string[];
  offers: string[];
  cancelled: boolean;
}

export interface Page {
  url: string;
  /** Folded. A line break is where one element ends or another begins. */
  text: string;
  parts: Part[];
  /** The page's title, and the one it gives itself when it is shared: from 0 to here in the text. */
  titleTo: number;
  /** All headings, 1 is the largest. */
  headings: { from: number; to: number; level: number }[];
  days: PageDay[];
  events: PageEvent[];
  /** The last day the page says it was published or changed; else the day it was read, if that is known. */
  touched?: string;
  /** The innermost part at a place of the text. */
  partAt(at: number): number;
}

const SKIP = new Set(['script', 'style', 'template', 'svg', 'math', 'iframe', 'object', 'select', 'head']);
/** What stands beside the matter of a page: other shows, menus. */
export const ASIDE = new Set(['nav', 'aside', 'footer']);
const attr = (node: Element, name: string): string | undefined => node.attrs.find((a) => a.name === name)?.value;
const isElement = (node: Node): node is Element => 'tagName' in node;

const MAX_PARTS = 200_000;
/** A short page can be written so that its elements multiply when it is read: that would take all the memory. */
const MAX_ELEMENTS = 400_000;
/** What is nested deeper belongs to the part around it. */
const MAX_DEPTH = 250;
const MAX_EVENTS = 500;

const DAY = /^\s*(\d{4}-\d\d-\d\d)/;
/** The day of "2027-03-12T19:30:00+01:00". In UTC a late hour may be the next day where the show is, an early one the evening before in America. */
function dayOf(value: unknown): string | undefined {
  const day = typeof value === 'string' ? DAY.exec(value)?.[1] : undefined;
  if (!day) return undefined;
  const utc = /T(\d\d):?\d\d.*(?:Z|[+-]00:?00)\s*$/i.exec((value as string).slice(0, 50));
  return utc && (Number(utc[1]) >= 20 || Number(utc[1]) < 9) ? undefined : day;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const name = (value: unknown): string => (isObject(value) ? str(value.name) : str(value));

function readEvents(json: string, into: Page): void {
  let data: unknown;
  try {
    // some sites leave line breaks inside the texts, or wrap it in a comment
    data = JSON.parse(json.trim().replace(/^(?:<!--|(?:\/\/ ?)?<!\[CDATA\[)/, '').replace(/(?:-->|(?:\/\/ ?)?\]\]>)$/, '').replace(/[\x00-\x1f]+/g, ' '));
  } catch {
    return;
  }
  const todo: unknown[] = [data];
  for (let seen = 0; todo.length && seen < 20_000; seen++) {
    const node = todo.pop();
    if (Array.isArray(node)) { for (const child of node) todo.push(child); continue; }
    if (!isObject(node)) continue;
    const types = list(node['@type']).map(str);
    for (const key of ['datePublished', 'dateModified']) {
      const day = DAY.exec(str(node[key]))?.[1];
      if (day && (!into.touched || day > into.touched)) into.touched = day;
    }
    if (types.some((t) => /(?:Event|Festival)$/.test(t)) && node.startDate !== undefined && into.events.length < MAX_EVENTS) {
      const places = list(node.location).flatMap((l) => {
        if (!isObject(l)) return [str(l)];
        const addresses = list(l.address).flatMap((a) => (isObject(a) ? [str(a.addressLocality), str(a.addressRegion), str(a.streetAddress), name(a.addressCountry)] : [str(a)]));
        return [str(l.name), ...addresses];
      });
      const offers = list(node.offers).flatMap((o) => (isObject(o) ? [str(o.url), ...list(o.offers).map((x) => (isObject(x) ? str(x.url) : ''))] : []));
      into.events.push({
        name: fold(str(node.name)),
        days: DAY.test(str(node.startDate)) ? [] : findDays(fold(str(node.startDate))),
        start: dayOf(node.startDate),
        end: dayOf(node.endDate),
        place: fold(places.filter(Boolean).join(' , ')),
        performers: [...list(node.performer), ...list(node.performers)].map((p) => fold(name(p))).filter(Boolean),
        offers: offers.filter(Boolean),
        cancelled: /cancell?ed|postponed/i.test(str(node.eventStatus)),
      });
    }
    for (const child of Object.values(node)) if (typeof child === 'object' && child !== null) todo.push(child);
  }
}

/** The beginning of what an element says: enough for a date. */
function beginningOf(node: Element): string {
  let text = '';
  const todo: Node[] = [...node.childNodes].slice(0, 20).reverse();
  for (let seen = 0; todo.length && seen < 20 && text.length < 200; seen++) {
    const next = todo.pop()!;
    if (next.nodeName === '#text') text += ` ${(next as DefaultTreeAdapterTypes.TextNode).value.slice(0, 200)}`;
    else if ('childNodes' in next) todo.push(...next.childNodes.slice(0, 20).reverse());
  }
  return fold(text);
}

/** readOn (YYYY-MM-DD): the day the page was opened. Throws a RangeError when the page is made of too much. */
export function readPage(html: string, url: string, readOn?: string): Page {
  let elements = 0;
  const treeAdapter: typeof defaultTreeAdapter = {
    ...defaultTreeAdapter,
    createElement: (...args) => {
      if (++elements > MAX_ELEMENTS) throw new RangeError('too many elements');
      return defaultTreeAdapter.createElement(...args);
    },
  };
  const document = parse(html, { scriptingEnabled: false, treeAdapter });
  const parts: Part[] = [{ tag: '#page', up: -1, from: 0, to: 0 }];
  const depth = [0];
  const addPart = (part: Part): number => {
    if (parts.length >= MAX_PARTS || depth[part.up] >= MAX_DEPTH) return -1;
    depth.push(depth[part.up] + 1);
    return parts.push(part) - 1;
  };
  const pieces: string[] = [];
  let length = 0;
  const starts: number[] = []; // where each piece of text starts, and the part it is in
  const owners: number[] = [];
  const say = (raw: string, part: number) => {
    const text = fold(raw);
    if (!text) return;
    starts.push(length);
    owners.push(part);
    pieces.push(text);
    length += text.length + 1;
  };
  const page: Page = { url, text: '', parts, titleTo: 0, headings: [], days: [], events: [], partAt: () => 0 };

  // First what the head says, and the data for machines wherever it is
  const all: Node[] = [document];
  let title = '';
  while (all.length) {
    const node = all.pop()!;
    if ('childNodes' in node) for (let i = node.childNodes.length - 1; i >= 0; i--) all.push(node.childNodes[i]);
    if (!isElement(node)) continue;
    const words = () => node.childNodes.map((c) => ('value' in c ? c.value : '')).join('');
    if (node.tagName === 'title' && !title && node.namespaceURI.endsWith('xhtml')) say(title = words(), 0);
    if (node.tagName === 'script' && /ld\+json/i.test(attr(node, 'type') ?? '')) readEvents(words(), page);
    if (node.tagName === 'meta') {
      const key = (attr(node, 'property') ?? attr(node, 'name') ?? '').toLowerCase();
      const content = attr(node, 'content') ?? '';
      if (key === 'og:title' || key === 'og:description' || key === 'description') say(content, 0);
      if (/^(?:article:(?:published|modified)_time|og:updated_time)$/.test(key)) {
        const day = DAY.exec(content)?.[1];
        if (day && (!page.touched || day > page.touched)) page.touched = day;
      }
    }
  }
  page.titleTo = length;

  // Then what one reads, in its order
  type Step = { node: Node; up: number } | { open: number } | { close: number };
  const steps: Step[] = [{ node: document, up: 0 }];
  /** Elements that show a day and tell it to machines, too. */
  const times: { part: Part; day: string }[] = [];
  while (steps.length) {
    const step = steps.pop()!;
    if ('open' in step) { parts[step.open].from = length; continue; }
    if ('close' in step) { parts[step.close].to = length; continue; }
    const { node, up } = step;
    if (node.nodeName === '#text') { say((node as DefaultTreeAdapterTypes.TextNode).value, up); continue; }
    if (!('childNodes' in node)) continue;
    let me = up;
    if (isElement(node)) {
      if (SKIP.has(node.tagName)) continue;
      if (node.tagName === 'img') { say(attr(node, 'alt') ?? '', up); continue; }
      const added = node.tagName === 'br' ? -1 : addPart({ tag: node.tagName, up, from: length, to: length, ...(node.tagName === 'a' && { href: attr(node, 'href') }) });
      if (added >= 0) {
        me = added;
        steps.push({ close: me });
      }
      // what a button is for, told to who can't see its picture: "Save Clutch in Belfast on Jun 16, 2027"
      if (node.tagName === 'a' || node.tagName === 'button') say(attr(node, 'aria-label') ?? '', me);
      if (node.tagName === 'time') {
        const told = attr(node, 'datetime');
        const day = dayOf(told);
        // what one reads counts: the other may be the day in UTC. But it may know the year
        if (!findDays(beginningOf(node)).length) { if (day) say(day, me); } else if (added >= 0 && DAY.test(told ?? '')) times.push({ part: parts[me], day: DAY.exec(told!)![1] });
      }
    }
    const children = node.childNodes;
    if (children.some((c) => c.nodeName === 'br')) {
      // the lines between two <br> are parts, too
      const lines: Node[][] = [[]];
      for (const child of children) if (child.nodeName === 'br') lines.push([]); else lines[lines.length - 1].push(child);
      const rows = lines.filter((l) => l.length).map((l) => ({ l, id: addPart({ tag: '#line', up: me, from: length, to: length }) }));
      for (const { l, id } of rows.reverse()) {
        if (id >= 0) steps.push({ close: id });
        for (let i = l.length - 1; i >= 0; i--) steps.push({ node: l[i], up: id >= 0 ? id : me });
        if (id >= 0) steps.push({ open: id });
      }
    } else for (let i = children.length - 1; i >= 0; i--) steps.push({ node: children[i], up: me });
  }
  parts[0].to = length;
  page.text = pieces.join('\n');
  page.days = findDays(page.text);
  let next = 0;
  for (const { part, day } of times) {
    while (next < page.days.length && page.days[next].to <= part.from) next++;
    const near = [0, -1, 1].map((shift) => new Date(Date.parse(day) + shift * 86_400_000)); // in UTC it may be the day before or after
    // one element tells one time: what holds a whole list of days is something else
    for (let i = next; i < Math.min(page.days.length, next + 4) && page.days[i].from < part.to; i++) {
      for (const end of page.days[i].ends) {
        if (end.year === undefined) end.year = near.find((at) => end.options.some(([d, m]) => d === at.getUTCDate() && m === at.getUTCMonth() + 1))?.getUTCFullYear();
      }
    }
  }
  page.headings = parts.filter((p) => /^h[1-6]$/.test(p.tag) && p.to > p.from).map(({ from, to, tag }) => ({ from, to, level: Number(tag[1]) }));
  page.touched ??= readOn;
  page.partAt = (at) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= at) low = middle; else high = middle - 1; }
    return owners[low] ?? 0;
  };
  return page;
}
