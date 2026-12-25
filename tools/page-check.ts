/**
 * Run the page check (concert-tracker/lib/pageCheck, #347) over answers that were kept, and print what it
 * confirms and why not. For a change of the check, or to look at a new source before it is built in.
 *
 *     cd concert-tracker && npx tsx ../tools/page-check.ts claims.json [--pages folder] [--all]
 *
 * claims.json: [{ artist, day, cities, urls, venue?, eventName?, lastDay?, lineup?, longerNames? }]
 * --pages: read stored copies, named after the SHA-1 of the address ("OK " and the page), and ask nobody.
 *          Without it the pages are opened as the app opens them, one of a site every two seconds.
 * --all:   also list what is confirmed, with what the page says besides and the ticket link.
 */
import { createHash } from 'crypto';
import { existsSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';
import type { Claim } from '../concert-tracker/lib/pageCheck/check';
import { openPage, type Opened } from '../concert-tracker/lib/pageCheck/openPage';
import { reader, verify, type Verdict } from '../concert-tracker/lib/pageCheck/verify';

const args = process.argv.slice(2);
const folder = args.includes('--pages') ? args[args.indexOf('--pages') + 1] : undefined;
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--pages');
if (!file || (args.includes('--pages') && !folder)) { console.error('usage: page-check.ts claims.json [--pages folder] [--all]'); process.exit(2); }

async function stored(url: string): Promise<Opened> {
  const path = join(resolve(folder!), createHash('sha1').update(url).digest('hex'));
  const text = existsSync(path) ? readFileSync(path, 'utf8') : 'ERR not kept';
  if (!text.startsWith('OK ')) return { kind: 'unopened', why: text.slice(4, 60), again: false };
  return { kind: 'page', url, on: statSync(path).mtime.toISOString().slice(0, 10), html: text.slice(3) };
}

const says = (v: Verdict): string => {
  if (v.kind !== 'confirmed') return v.kind === 'unopened' ? v.why : '';
  const { lastDay, venue, eventName, lineup } = v.said;
  return [...v.pages, [lastDay && 'last day', venue && 'venue', eventName && 'name', lineup.length && `with ${lineup.join(', ')}`].filter(Boolean).join('; '), v.ticketUrl && `tickets: ${v.ticketUrl}`].filter(Boolean).join(' | ');
};

async function main() {
  const claims: (Claim & { urls: string[] })[] = JSON.parse(readFileSync(file!, 'utf8'));
  const read = reader(undefined, folder ? stored : openPage);
  // Sites answer side by side, each in its own turn; the lines are printed in the order of the file
  const verdicts = await Promise.all(claims.map((claim) => verify(claim, claim.urls, read)));
  const why = new Map<string, number>();
  let twice = 0;
  for (const [i, claim] of claims.entries()) {
    const verdict = verdicts[i];
    const reason = verdict.kind === 'not there' ? `not there: ${verdict.missing}` : verdict.kind;
    why.set(reason, (why.get(reason) ?? 0) + 1);
    if (verdict.kind === 'confirmed' && verdict.pages.length > 1) twice++;
    if (verdict.kind !== 'confirmed') console.log([reason, claim.artist, claim.day, claim.cities[0], says(verdict), ...claim.urls].filter(Boolean).join(' | '));
    else if (args.includes('--all')) console.log([reason, claim.artist, claim.day, claim.cities[0], says(verdict)].join(' | '));
  }
  console.log(`\n${claims.length} claims`);
  for (const [reason, n] of [...why].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(5)}  ${reason}${reason === 'confirmed' ? ` (${twice} by two pages)` : ''}`);
}

void main();
