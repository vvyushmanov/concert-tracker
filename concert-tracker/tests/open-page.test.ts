/**
 * How a page somebody else named is opened (lib/pageCheck/openPage.ts, robots.ts): never one of our own
 * network, never too much of it, and politely. The sites are a server on this machine; a name that looks
 * public leads to it.
 *
 *   npx tsx tests/open-page.test.ts
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { forgetPages, isPublic, network, openPage } from '@/lib/pageCheck/openPage';
import { isAllowed, readRobots } from '@/lib/pageCheck/robots';
import { clock } from '@/lib/providers/clock';

let passed = 0;
let bad = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  g === w ? passed++ : bad++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};

type Answer = (response: ServerResponse, request: IncomingMessage) => void;
/** By "host/path"; what isn't here is a 404. */
const site: Record<string, Answer> = {};
const html = (body: string, headers: Record<string, string> = {}): Answer => (r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...headers }); r.end(body); };
const plain = (text: string): Answer => (r) => { r.writeHead(200, { 'Content-Type': 'text/plain' }); r.end(text); };
const status = (code: number, headers: Record<string, string> = {}): Answer => (r) => { r.writeHead(code, headers); r.end('<p>page of an error</p>'); };
const to = (address: string): Answer => status(302, { Location: address });

/** What was asked, in its order, and how many at the same time from one site. */
let asked: string[] = [];
let headers: IncomingMessage['headers'] = {};
const atWork = new Map<string, number>();
let most = 0;
const server = createServer((request, response) => {
  const host = request.headers.host ?? '';
  asked.push(host + request.url);
  headers = request.headers;
  atWork.set(host, (atWork.get(host) ?? 0) + 1);
  most = Math.max(most, atWork.get(host)!);
  response.on('close', () => atWork.set(host, atWork.get(host)! - 1));
  (site[host + request.url] ?? status(404))(response, request);
});

/** Its time runs only while somebody waits. */
let now = Date.UTC(2026, 11, 20, 12);
let waits: number[] = [];
clock.now = () => now;
clock.sleep = async (ms, signal) => { signal?.throwIfAborted(); waits.push(ms); now += ms; };

const dns: Record<string, string[]> = {};
network.addresses = async (host) => {
  if (host.startsWith('missing')) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  if (host.startsWith('flaky')) throw Object.assign(new Error('try again'), { code: 'EAI_AGAIN' });
  return dns[host] ?? ['93.184.215.14'];
};
const reached: string[] = [];

/** 'page', or why not, with a + where it may work later. */
const how = async (address: string) => { const o = await openPage(address); return o.kind === 'page' ? 'page' : `${o.why}${o.again ? ' +' : ''}`; };
const fresh = () => { forgetPages(); asked = []; waits = []; };

async function main() {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;
  network.to = (address, wanted, secure) => { reached.push(`${address}:${wanted}${secure ? ' secure' : ''}`); return { host: '127.0.0.1', port, secure: false }; };

  console.log('— a page —');
  site['band.example/tour?x=1'] = html('<p>Köln</p>');
  eq(await openPage('https://band.example/tour?x=1#dates'), { kind: 'page', url: 'https://band.example/tour?x=1', on: '2026-12-20', html: '<p>Köln</p>' }, 'its text, its address and the day');
  eq(asked, ['band.example/robots.txt', 'band.example/tour?x=1'], 'after its robots.txt');
  eq(reached.at(-1), '93.184.215.14:443 secure', 'at the address that was looked up');
  eq([headers['user-agent'], headers.cookie, headers.referer, headers.from].map(String), ['ConcertTracker/1.0', 'undefined', 'undefined', 'undefined'], 'the application\'s name, and nothing about anybody');
  site['band.example/old'] = to('/new');
  site['band.example/new'] = to('http://www.band.example/newest');
  site['www.band.example/newest'] = html('here');
  const moved = await openPage('http://band.example/old');
  eq(moved.kind === 'page' && [moved.url, moved.html], ['http://www.band.example/newest', 'here'], 'where it moved to');

  console.log('— letters —');
  const bytes = (body: Buffer, type: string): Answer => (r) => { r.writeHead(200, { 'Content-Type': type }); r.end(body); };
  site['a.example/header'] = bytes(Buffer.from([0xd1, 0xee, 0xf4, 0xe8, 0xff]), 'text/html; charset=windows-1251');
  site['a.example/meta'] = bytes(Buffer.concat([Buffer.from('<meta charset="iso-8859-1">K'), Buffer.from([0xf6]), Buffer.from('ln')]), 'text/html');
  site['a.example/unknown'] = bytes(Buffer.from('Köln'), 'text/html; charset=klingon');
  site['a.example/gzip'] = (r) => { r.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' }); r.end(gzipSync('Köln')); };
  site['a.example/br'] = (r) => { r.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'br' }); r.end(brotliCompressSync('Köln')); };
  const read = async (address: string) => { const o = await openPage(address); return o.kind === 'page' ? o.html : o.why; };
  eq(await read('https://a.example/header'), 'София', 'as the header says');
  site['a.example/polish'] = bytes(Buffer.from([0x57, 0x72, 0x6f, 0x63, 0xb3, 0x61, 0x77]), 'text/html; charset=windows-1250');
  site['a.example/turkish'] = bytes(Buffer.from([0xdd, 0x73, 0x74]), 'text/html; charset=iso-8859-9');
  eq([await read('https://a.example/polish'), await read('https://a.example/turkish')], ['Wrocław', 'İst'], 'in Polish and in Turkish');
  eq((await read('https://a.example/meta')).slice(-4), 'Köln', 'as the page says');
  eq([await read('https://a.example/unknown'), await read('https://a.example/gzip'), await read('https://a.example/br')], ['Köln', 'Köln', 'Köln'], 'a name nobody knows, and packed ones');

  console.log('— never inside our own network —');
  fresh();
  for (const [address, why] of [
    ['http://127.0.0.1/', 'no name of a site'], ['http://2130706433/', 'no name of a site'], ['http://0x7f.1/', 'no name of a site'], ['http://[::1]/', 'no name of a site'], ['http://[::ffff:10.0.0.1]/', 'no name of a site'],
    ['http://8.8.8.8/', 'no name of a site'], ['http://localhost/', 'no name of a site'], ['http://mariadb:3306/', 'another port'], ['http://mariadb/', 'no name of a site'], ['https://band.example:8443/', 'another port'],
    ['ftp://band.example/', 'neither http nor https'], ['file:///etc/passwd', 'neither http nor https'], ['javascript:alert(1)', 'neither http nor https'], ['https://me:word@band.example/', 'an address with a password'],
    ['band.example/tour', 'no address'], ['', 'no address'], [`https://band.example/${'x'.repeat(3000)}`, 'address too long'],
  ]) eq(await how(address), why, address.slice(0, 50) || '(empty)');
  dns['inside.example'] = ['10.0.0.5'];
  dns['both.example'] = ['93.184.215.14', '192.168.1.1'];
  dns['none.example'] = [];
  eq([await how('https://inside.example/'), await how('https://both.example/'), await how('https://none.example/')], ['not a public address', 'not a public address', 'no such site'], 'a name that leads there, and one that leads there, too');
  for (const [i, address] of ['http://169.254.169.254/latest/meta-data/', 'http://inside.example/', 'http://localhost/', 'https://band.example:9200/'].entries()) {
    site[`trap.example/${i}`] = to(address);
    eq((await how(`https://trap.example/${i}`)).replace(/^(?:no name of a site|not a public address|another port)$/, 'refused'), 'refused', `a redirect to ${address}`);
  }
  eq(asked.filter((a) => !a.startsWith('trap.example/')), [], 'nobody there was asked');
  const all = (list: string[]) => [...new Set(list.map(isPublic))];
  eq(all(['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1', 'fc00::1', 'fd12::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1', '2001:db8::1', '2002:a00:1::', 'band.example', '']), [false], 'what isn\'t public');
  eq(all(['8.8.8.8', '93.184.215.14', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '2a01:4f8::1']), [true], 'what is');

  console.log('— not too much —');
  fresh();
  site['big.example/plain'] = html('x'.repeat(5 * 1024 * 1024));
  site['big.example/packed'] = (r) => { r.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' }); r.end(gzipSync(Buffer.alloc(50 * 1024 * 1024))); };
  site['big.example/zstd'] = html('x', { 'Content-Encoding': 'zstd' });
  site['big.example/pdf'] = html('%PDF', { 'Content-Type': 'application/pdf' });
  site['big.example/circle'] = to('/circle');
  eq([await how('https://big.example/plain'), await how('https://big.example/packed'), await how('https://big.example/zstd'), await how('https://big.example/pdf'), await how('https://big.example/circle')],
    ['too large', 'too large', 'packed in a way we don\'t know', 'no web page', 'too many redirects'], 'a large one, one that is large once unpacked, no page, a circle');
  network.timeLimitMs = 200;
  site['slow.example/silent'] = () => {};
  site['slow.example/drops'] = (r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); const timer = setInterval(() => r.write('x'), 20); r.on('close', () => clearInterval(timer)); };
  eq([await how('https://slow.example/silent'), await how('https://slow.example/drops')], ['timeout +', 'timeout +'], 'one that doesn\'t answer, and one that never ends');
  network.timeLimitMs = 20_000;
  site['cut.example/'] = (r) => { r.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': '100' }); r.write('x'); setTimeout(() => r.destroy(), 20); };
  site['cut.example/reset'] = (r) => { r.destroy(); };
  eq([await how('https://cut.example/'), await how('https://cut.example/reset')], ['connection error +', 'connection error +'], 'a connection that breaks');
  eq([await how('https://missing.example/'), await how('https://flaky.example/')], ['no such site', 'robots.txt can\'t be read +'], 'a name that doesn\'t exist, and one that can\'t be looked up now');

  console.log('— who turns us away —');
  fresh();
  site['no.example/403'] = status(403);
  site['no.example/check'] = status(403, { 'cf-mitigated': 'challenge' });
  site['no.example/500'] = status(500);
  eq([await how('https://no.example/403'), await how('https://no.example/gone'), await how('https://no.example/check'), await how('https://no.example/500')], ['HTTP 403', 'HTTP 404', 'a bot check', 'HTTP 500 +'], 'refused, gone, a bot check, broken');
  const before = asked.length;
  await how('https://no.example/check');
  eq(asked.length, before, 'it isn\'t asked again');
  fresh();
  eq([await how('https://www.songkick.com/artists/1'), await how('https://bandsintown.com./a/1'), asked.length], ['closed site', 'closed site', 0], 'a closed site isn\'t asked at all');
  site['band.example/closed'] = to('https://www.songkick.com/artists/1');
  eq(await how('https://band.example/closed'), 'closed site', 'nor by a redirect');
  site['busy.example/'] = status(429, { 'Retry-After': '600' });
  eq([await how('https://busy.example/'), await how('https://busy.example/other')], ['HTTP 429 +', 'the site wants longer pauses +'], 'one that wants to be left alone is');

  fresh();
  eq(await Promise.all(['1', '2', '3'].map((p) => { site[`busy.example/${p}`] = status(429, { 'Retry-After': '600' }); return how(`https://busy.example/${p}`); })), ['HTTP 429 +', 'the site wants longer pauses +', 'the site wants longer pauses +'], 'also by those who stood in line already');
  fresh();
  site['wary.example/robots.txt'] = plain('User-agent: *\nCrawl-delay: 20');
  site['wary.example/1'] = status(503, { 'Retry-After': '1' });
  site['wary.example/2'] = html('2');
  eq([await how('https://wary.example/1'), await how('https://wary.example/2'), waits], ['HTTP 503 +', 'page', [2000, 20_000]], 'a short wish doesn\'t end a longer pause');

  console.log('— robots.txt —');
  fresh();
  site['r.example/robots.txt'] = plain('User-agent: *\nDisallow: /private\nCrawl-delay: 5\n');
  site['r.example/tour'] = html('tour');
  site['r.example/hidden'] = to('/private/tour');
  site['r.example/private/tour'] = html('private');
  eq([await how('https://r.example/private/tour'), await how('https://r.example/tour'), await how('https://r.example/hidden')], ['robots.txt says no', 'page', 'robots.txt says no'], 'what it forbids isn\'t opened, by a redirect neither');
  eq(asked, ['r.example/robots.txt', 'r.example/tour', 'r.example/hidden'], 'it is read once');
  eq(waits, [2000, 5000], 'the pause it asks for');
  site['down.example/robots.txt'] = status(503);
  site['far.example/robots.txt'] = to('https://www.far.example/robots.txt');
  site['www.far.example/robots.txt'] = plain('User-agent: *\nDisallow: /');
  site['long.example/robots.txt'] = plain('User-agent: *\nCrawl-delay: 3600');
  site['long.example/1'] = html('1');
  eq([await how('https://down.example/'), await how('https://far.example/')], ['robots.txt can\'t be read +', 'robots.txt says no'], 'one that can\'t be read now, and one that is somewhere else');
  eq([await how('https://long.example/1'), await how('https://long.example/2')], ['page', 'the site wants longer pauses +'], 'a pause of an hour isn\'t waited for');
  const rules = (text: string, ...paths: string[]) => paths.map((path) => isAllowed(readRobots(text), path));
  eq(rules('', '/x'), [true], 'an empty one');
  eq(rules('User-agent: *\nDisallow:', '/x'), [true], 'an empty rule');
  eq(rules('User-agent: *\nDisallow: /\n\nUser-agent: ConcertTracker/1.0\nDisallow: /b', '/a', '/b'), [true, false], 'the rules for our own name go before those for everybody');
  eq(rules('User-agent: *\nDisallow: /admin\n\nUser-agent: 360Spider\nDisallow: /\n\nUser-agent: 008\nDisallow: /', '/tour', '/admin'), [true, false], 'a name that begins with a number isn\'t everybody');
  eq(rules('User-agent: other\nUser-agent: *\nDisallow: /a\n\nUser-agent: other\nDisallow: /b', '/a', '/b'), [false, true], 'rules for several names, and for others');
  eq(rules('User-agent: *\nDisallow: /a\nAllow: /a/tour\nDisallow: /b\nAllow: /b', '/a/x', '/a/tour/1', '/b'), [false, true, true], 'the longest rule, and of two as long the one that allows');
  eq(rules('User-agent: *\nDisallow: /*.pdf$\nDisallow: /*?sort=\nDisallow: /x*y*z', '/a.pdf', '/a.pdf?1', '/l?sort=1', '/x1y2z3', '/xz'), [false, true, false, false, true], '* and $');
  eq(rules('user-AGENT : *\r\nDISALLOW : /tour%2Dold # not these\r\nDisallow: /Köln', '/tour-old', '/tour%2Dold/1', '/K%C3%B6ln', '/koln'), [false, false, false, true], 'other ways to write it');
  const from = Date.now();
  isAllowed(readRobots(`User-agent: *\n${`Disallow: /${'*a'.repeat(500)}b\n`.repeat(400)}`), `/${'a'.repeat(1900)}`);
  eq(Date.now() - from < 3000, true, 'rules made to take long');

  console.log('— one page of a site at a time —');
  fresh();
  const later: Answer = (r) => { setTimeout(() => html('x')(r, null as never), 30); };
  for (const p of ['1', '2', '3']) site[`one.example/${p}`] = later;
  most = 0;
  eq(await Promise.all(['1', '2', '3'].map((p) => how(`https://one.example/${p}`))), ['page', 'page', 'page'], 'three at once');
  eq([most, waits], [1, [2000, 2000, 2000]], 'one after another, with a pause between them');
  eq(asked.filter((a) => a.endsWith('robots.txt')).length, 1, 'and one robots.txt for all');

  console.log('— once a day —');
  fresh();
  site['day.example/'] = html('first');
  await openPage('https://day.example/');
  site['day.example/'] = html('second');
  now += 23 * 3_600_000;
  eq(await openPage('https://day.example/#top'), { kind: 'page', url: 'https://day.example/', on: '2026-12-20', html: 'first' }, 'the page opened today, with the day it was opened');
  now += 2 * 3_600_000;
  eq(await read('https://day.example/'), 'second', 'the day after it is opened again');
  site['day.example/broken'] = status(500);
  await openPage('https://day.example/broken');
  site['day.example/broken'] = html('works');
  eq(await how('https://day.example/broken'), 'HTTP 500 +', 'a failure isn\'t asked about at once');
  now += 16 * 60_000;
  eq(await how('https://day.example/broken'), 'page', 'but soon');

  fresh();
  site['same.example/tour'] = later;
  eq([await Promise.all(['', '#dates', '#top'].map((h) => how(`https://same.example/tour${h}`))), asked.filter((a) => a.endsWith('/tour')).length], [['page', 'page', 'page'], 1], 'three who want one page at the same time get it from one request');

  console.log('— stopped —');
  fresh();
  const leaves = new AbortController();
  const left = openPage('https://same.example/tour', leaves.signal).then(() => 'answered', () => 'thrown');
  const stays = how('https://same.example/tour');
  leaves.abort();
  eq([await left, await stays], ['thrown', 'page'], 'one of two who wait leaves: the other gets the page');
  const stop = new AbortController();
  const waiting = openPage('https://slow.example/silent', stop.signal).then(() => 'answered', () => 'thrown');
  while (!asked.includes('slow.example/silent')) await new Promise((resolve) => { setTimeout(resolve, 5); });
  stop.abort();
  eq(await waiting, 'thrown', 'whoever stops it gets no answer');
  eq(await how('https://slow.example/other'), 'HTTP 404', 'and the site isn\'t blocked by it');
}

void main().then(() => {
  console.log(`\n${passed} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
});
