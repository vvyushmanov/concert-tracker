/*
 * fakeWindow.js — a scraper window without Electron, for the tests.
 */
const { EventEmitter } = require('events');

// A fake BrowserWindow that emits what Electron emits. `script` maps a path
// to what its loads do: a number = loads fine with that many events; an
// array = one outcome per load, the last repeating. Outcomes besides numbers:
//   'net'     — the navigation fails (did-fail-load -106, Chromium's error page)
//   'http503' — the server answers 503 with no events on the page
//   'http404' — the server answers 404 with no events on the page
//   'timeout' — the load never stops (the 30 s safety timer has to end it)
//   'aborted' — ERR_ABORTED (-3), then the page loads empty with a 200
//   'check'   — the site's human check comes instead of the page
function fakeWin(script) {
  const wc = new EventEmitter();
  let url = '';
  let shown = { url: '', count: 0 };
  const loads = {};
  wc.isDestroyed = () => false;
  wc.getURL = () => url; // like Electron: still the URL we asked for, even when the load failed
  wc.executeJavaScript = async () => ({
    url: shown.url, isChallenge: !!shown.check, count: shown.count,
    events: Array.from({ length: shown.count }, (_, i) => ({ event_url: `${url}#${i}` })),
  });
  const loadURL = async (u) => {
    url = u;
    const p = new URL(u).pathname;
    const n = (loads[p] = (loads[p] || 0) + 1);
    const seq = script[p];
    const o = Array.isArray(seq) ? seq[Math.min(n, seq.length) - 1] : (seq || 0);
    setImmediate(() => {
      const ok = (status, count) => {
        shown = { url: u, count };
        wc.emit('did-navigate', {}, u, status, '');
        wc.emit('did-stop-loading');
      };
      if (o === 'net') {
        shown = { url: 'chrome-error://chromewebdata/', count: 0 };
        wc.emit('did-fail-load', {}, -106, 'ERR_INTERNET_DISCONNECTED', u, true);
        wc.emit('did-stop-loading');
      } else if (o === 'http503') ok(503, 0);
      else if (o === 'http404') ok(404, 0);
      else if (o === 'timeout') shown = { url: u, count: 0 };
      else if (o === 'aborted') { wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', u, true); ok(200, 0); }
      else if (o === 'check') { ok(200, 0); shown.check = true; }
      else ok(200, o);
    });
  };
  return { isDestroyed: () => false, webContents: wc, loadURL, loads };
}

module.exports = { fakeWin };
