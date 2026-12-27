/**
 * Links to the pages of a concert's sources (#345):
 *   npx tsx tests/source-links.test.ts
 */
import { goneSites, sourceLinks } from '@/lib/sourceLinks';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

const listing = (n: number) => `https://en.concerts-metal.com/concert_-_x-${n}.html`;
const from = (eventUrl: string, goneAt: number | null = null, pages: string | null = null) => ({ eventUrl, goneAt, pages });
const shown = (...args: Parameters<typeof sourceLinks>) => sourceLinks(...args).map(({ site, url }) => `${site} ${url}`);

eq(shown(listing(1), [from(listing(1))]), [`concerts-metal.com ${listing(1)}`], 'one source: its page, by the name of the site');
eq(shown(listing(1), []), [`concerts-metal.com ${listing(1)}`], 'a concert without a source has its own address');
eq(shown(listing(2), [from(listing(1)), from(listing(2))]), [`concerts-metal.com ${listing(2)}`], 'two listings of one site: the one the concert follows');
eq(
  shown(listing(1), [from(listing(1)), from('https://www.band.example/tour', null, '["https://www.band.example/tour","https://hall.example/42","https://band.example/news"]')]),
  [`concerts-metal.com ${listing(1)}`, 'band.example https://www.band.example/tour', 'hall.example https://hall.example/42'],
  'a search: each site that names the concert, once',
);
eq(shown('https://band.example/tour', [from(listing(1)), from('https://band.example/tour')]).map((l) => l.split(' ')[0]), ['band.example', 'concerts-metal.com'], 'the page the concert shows comes first');
eq(shown(listing(1), [from(listing(1), 5), from('https://band.example/', 5)]), [`concerts-metal.com ${listing(1)}`], 'a source that has lost the concert is no link, the own address stays');
eq(shown('javascript:alert(1)', [from('no address'), from('ftp://files.example/x', null, 'no json')]), [], 'only pages of the web');
eq(sourceLinks('https://en.example/x', []).map((l) => l.site), ['en.example'], 'a site called "en" keeps its name');

const band = 'https://band.example/tour';
eq(goneSites([from(listing(1)), from(band)]), [], 'nobody has dropped it');
eq(goneSites([from(listing(1), 5), from(band)]), ['concerts-metal.com'], 'who has, by the name of the site');
eq(goneSites([from(listing(1), 5), from(listing(2)), from(band, 5, JSON.stringify([band, 'https://hall.example/42']))]), ['band.example', 'hall.example'], 'not one with another listing of it; each site of a search');
eq(goneSites([from('no address', 5)]), [], 'an address that is none has no name');

console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
