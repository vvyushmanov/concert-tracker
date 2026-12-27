/**
 * UI tests (#116): the flows people use, in a real browser, against the production build
 * and a throwaway database of made-up concerts. Run them with tools/ui-tests.sh, which
 * brings the database and the build.
 */
import { defineConfig } from '@playwright/test';
// First, before anything opens a database: only one named *_test.
import './tests/require-test-db';
import { PROVIDER_URLS } from './tests/fake-spotify';

const port = Number(process.env.UI_PORT ?? 3119);
const baseURL = `http://localhost:${port}`;
const ci = !!process.env.CI;
/** tests/fake-telegram.ts, instead of Telegram (#9). The specs reach it by TELEGRAM_API_URL too. */
const telegramPort = port + 1;
process.env.TELEGRAM_API_URL = `http://localhost:${telegramPort}`;
/** tests/fake-spotify.ts, instead of Spotify (#165) and every other provider but Telegram. */
const spotifyPort = port + 2;
process.env.SPOTIFY_API_URL = `http://localhost:${spotifyPort}`;
/** tests/fake-google.ts, instead of Google (#196). */
const googlePort = port + 3;
process.env.GOOGLE_ACCOUNTS_URL = `http://localhost:${googlePort}`;
/** The specs seal with it what the server opens (lib/secretBox.ts). */
process.env.AUTH_SECRET = 'ui-tests-only';

export default defineConfig({
  testDir: 'ui-tests',
  outputDir: 'ui-tests/out/results',
  globalSetup: './ui-tests/global-setup.ts',
  fullyParallel: true,
  // 6 are through no sooner on a laptop: each test takes half as long again, and the long ones ran out of their time (#208).
  workers: ci ? 2 : 4,
  forbidOnly: ci,
  // A second try gets a trace. The report still calls the test flaky: look into it, don't ignore it.
  retries: ci ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: [['list'], ['html', { outputFolder: 'ui-tests/out/report', open: 'never' }], ...(ci ? ([['github']] as const) : [])],
  use: {
    baseURL,
    locale: 'en-GB',
    timezoneId: 'UTC',
    screenshot: 'only-on-failure',
    // The film strip costs a tenth of every test's time (#310). A developer has the rest of the trace, and the screenshot of the failure.
    trace: ci ? 'retain-on-failure' : { mode: 'retain-on-failure', screenshots: false },
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  ],
  webServer: [{
    command: `npx tsx tests/fake-telegram.ts ${telegramPort}`,
    url: process.env.TELEGRAM_API_URL,
    reuseExistingServer: false,
  }, {
    command: `npx tsx tests/fake-spotify.ts ${spotifyPort}`,
    url: process.env.SPOTIFY_API_URL,
    reuseExistingServer: false,
  }, {
    command: `npx tsx tests/fake-google.ts ${googlePort}`,
    url: process.env.GOOGLE_ACCOUNTS_URL,
    reuseExistingServer: false,
  }, {
    // What the image runs (Dockerfile): the standalone server, with the static files beside it.
    command: 'rm -rf .next/standalone/.next/static && cp -r .next/static .next/standalone/.next/static && node .next/standalone/server.js',
    url: `${baseURL}/login`,
    timeout: 60_000,
    // A server that already runs may have another database.
    reuseExistingServer: false,
    env: {
      PORT: String(port),
      HOSTNAME: 'localhost',
      // The image's time zone.
      TZ: 'UTC',
      DATABASE_URL: process.env.DATABASE_URL!,
      AUTH_SECRET: process.env.AUTH_SECRET,
      AUTH_URL: baseURL,
      NEXTAUTH_URL: baseURL,
      AUTH_TRUST_HOST: 'true',
      INGEST_TOKEN: 'ui-tests-only',
      METRICS_TOKEN: 'ui-tests-metrics',
      INGEST_WORKER_ENABLED: 'false',
      FLIGHTS_JOB_ENABLED: 'false',
      FLIGHT_SEARCH_ENABLED: 'false',
      MONITORING_LINKS: 'Dashboard=https://grafana.example/d/one; Alerts=https://grafana.example/alerting/groups',
      TELEGRAM_BOT_TOKEN: '1:fake',
      TELEGRAM_API_URL: process.env.TELEGRAM_API_URL,
      ...Object.fromEntries(PROVIDER_URLS.map((name) => [name, process.env.SPOTIFY_API_URL!])),
      GOOGLE_ACCOUNTS_URL: process.env.GOOGLE_ACCOUNTS_URL,
      // As behind a proxy: the tests send the address (ui-tests/fixtures.ts).
      SIGN_IN_LIMIT_BY_ADDRESS: 'true',
    },
  }],
});
