/**
 * The data of a long page comes after its HTML, in parts. React may take the page over between two of
 * them, and must not lose its place in the HTML then, as it did in Next 15 (#189): it would draw
 * everything anew and report error 418, which fails a test. Here every part comes by itself, after a pause.
 */
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, prisma, test as base } from './fixtures';

/** Which one hits the moment depends on the machine and the page. */
const PAUSES_MS = [20, 60, 200];

const test = base.extend<{ slow: { ms: number } }>({
  slow: async ({}, use) => use({ ms: 0 }),
  /** The app, through a server that hands on a page in parts. */
  baseURL: async ({ baseURL, slow }, use) => {
    const { protocol, hostname, port } = new URL(baseURL!);
    const server = createServer((req, res) => {
      const ask = request({ hostname, port, path: req.url, method: req.method, headers: { ...req.headers, 'accept-encoding': 'identity' } }, async (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        if (!slow.ms || !answer.headers['content-type']?.startsWith('text/html')) return void answer.pipe(res);
        const html = Buffer.concat(await answer.toArray()).toString();
        for (const part of html.split(/(?=<script>self\.__next_f\.push)/)) {
          res.write(part);
          await new Promise((next) => setTimeout(next, slow.ms));
        }
        res.end();
      });
      ask.on('error', () => res.destroy());
      req.pipe(ask);
    });
    await new Promise<void>((ready) => server.listen(0, hostname, ready));
    await use(`${protocol}//${hostname}:${(server.address() as AddressInfo).port}`);
    server.closeAllConnections();
    server.close();
  },
});
test.use({ role: 'ADMIN' });

const PAGES = {
  artist: async () => `/artists/${(await prisma.artist.findUniqueOrThrow({ where: { name: 'Glass Cathedral' } })).id}`,
  countries: async () => '/countries',
  deliveries: async () => '/admin/ingest',
};
for (const [name, url] of Object.entries(PAGES)) {
  test(`${name}, with its data in parts`, async ({ page, slow }) => {
    await page.goto(await url()); // the scripts are in the browser's cache from here on
    for (const ms of PAUSES_MS) {
      slow.ms = ms;
      await page.reload({ waitUntil: 'networkidle' });
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    }
  });
}
