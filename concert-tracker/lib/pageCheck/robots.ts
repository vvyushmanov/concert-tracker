/**
 * What a site's robots.txt asks of us (RFC 9309): the rules for ConcertTracker if it names it, else those for
 * everybody. The longest rule that fits a path decides, and of two as long the one that allows.
 */
export interface Robots {
  rules: { path: string; allow: boolean }[];
  /** Crawl-delay: seconds between two requests. */
  pauseS?: number;
}

const NAME = 'concerttracker';
const MOST_RULES = 5_000;

/** A rule and a path have to be written the same way: "/a%7Eb" is "/a~b". */
function plain(path: string): string {
  try {
    return encodeURI(decodeURI(path)).replace(/%7E/gi, '~');
  } catch {
    return path;
  }
}

export function readRobots(text: string): Robots {
  const groups = new Map<string, Robots>();
  let agents: string[] = [];
  let isNaming = false;
  let count = 0;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.split('#', 1)[0];
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (!isNaming) agents = [];
      isNaming = true;
      const agent = value.startsWith('*') ? '*' : /^[a-z_-]+/i.exec(value)?.[0].toLowerCase() ?? ''; // "360Spider" isn't everybody
      agents.push(agent);
      if (agent === NAME || agent === '*') groups.set(agent, groups.get(agent) ?? { rules: [] });
      continue;
    }
    if (key !== 'allow' && key !== 'disallow' && key !== 'crawl-delay') continue;
    isNaming = false;
    for (const agent of new Set(agents)) {
      const group = groups.get(agent);
      if (!group) continue;
      if (key === 'crawl-delay') { const s = Number(value); if (value && s >= 0) group.pauseS = Math.max(group.pauseS ?? 0, s); } else if (value && ++count <= MOST_RULES) group.rules.push({ path: plain(value), allow: key === 'allow' });
    }
  }
  return groups.get(NAME) ?? groups.get('*') ?? { rules: [] };
}

/** `*` is any text, `$` at the end the end. Step by step, so that no rule takes long. */
function fits(rule: string, path: string): boolean {
  const isWhole = rule.endsWith('$');
  const parts = (isWhole ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    if (isWhole && i === parts.length - 1) return path.length - parts[i].length >= at && path.endsWith(parts[i]);
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return !isWhole || at === path.length;
}

export function isAllowed({ rules }: Robots, path: string): boolean {
  const it = plain(path);
  let best: { path: string; allow: boolean } | undefined;
  for (const rule of rules) {
    if (best && (rule.path.length < best.path.length || (rule.path.length === best.path.length && !rule.allow))) continue;
    if (fits(rule.path, it)) best = rule;
  }
  return best?.allow ?? true;
}
