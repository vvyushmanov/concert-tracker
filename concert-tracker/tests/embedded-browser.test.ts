/**
 * Which browser is another app's own (lib/embeddedBrowser.ts, #360). Pure, no database:
 *   npx tsx tests/embedded-browser.test.ts
 */
import { appOf, isEmbedded, realBrowser } from '@/lib/embeddedBrowser';

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP4A.250205.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';
const see = (ua: string) => [appOf(ua), isEmbedded(ua), realBrowser(ua)];

console.log('— apps that give their name —');
eq(appOf(`${IPHONE} Mobile/22F76 Instagram 393.1.0.36.70 (iPhone15,3; iOS 18_5; en_US; en; scale=3.00; 1290x2796; IABMV/1; 776538208) Safari/604.1`), 'Instagram', 'Instagram on an iPhone, also with "Safari" in it');
eq(appOf(`${ANDROID} Instagram 390.0.0.43.81 Android (35/15; 420dpi; 1080x2400; Google/google; Pixel 8; shiba; shiba; en_US; 772221111)`), 'Instagram', '  on Android');
eq(appOf(`${IPHONE} Mobile/22F76 [FBAN/FBIOS;FBAV/520.0.0.38.101;FBBV/756351453;FBDV/iPhone15,3;FBMD/iPhone;FBSN/iOS;FBSV/18.5;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5;FBRV/0;IABMV/1]`), 'Facebook', 'Facebook on an iPhone');
eq(appOf(`${IPHONE} Mobile/22G100 Safari/604.1 MetaIAB Facebook`), 'Facebook', '  the newer kind');
eq(appOf(`${ANDROID} [FB_IAB/FB4A;FBAV/520.0.0.44.99;IABMV/1;]`), 'Facebook', '  on Android');
eq(appOf(`${IPHONE} Mobile/14D27 [FBAN/MessengerForiOS;FBAV/117.0.0.36.70;FBDV/iPhone7,2]`), 'Messenger', 'Messenger is not called Facebook');
eq(appOf(`${ANDROID} [FB_IAB/MESSENGER;FBAV/118.0.0.19.82;]`), 'Messenger', '  on Android');
eq(appOf(`${IPHONE} Version/26.0.1 Mobile/15E148 Safari/604.1 [WAiOS/2.25.31]`), 'WhatsApp', 'WhatsApp');
eq(appOf('Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36 Telegram-Android/12.0.1 (Google Pixel 8; Android 15; SDK 35; HIGH)'), 'Telegram', 'Telegram, what a bot opens');

console.log('— apps that do not —');
eq(see(`${IPHONE} Mobile/15E148`), [null, true, 'Safari'], 'an iPhone without "Safari": some app');
eq(see(ANDROID), [null, true, 'Chrome'], 'Android with "wv": some app');

console.log('— ordinary browsers —');
for (const [name, ua, open] of [
  ['Safari on an iPhone (and Telegram there: only the page can tell)', `${IPHONE} Version/18.5 Mobile/15E148 Safari/604.1`, 'Safari'],
  ['Chrome on an iPhone', `${IPHONE} CriOS/140.0.7339.39 Mobile/15E148 Safari/604.1`, 'Safari'],
  ['Firefox on an iPhone', `${IPHONE} FxiOS/142.0 Mobile/15E148 Safari/605.1.15`, 'Safari'],
  ['Chrome on Android (and Telegram there)', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', 'Chrome'],
  ['Safari on a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15', 'your browser'],
  ['Chrome on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 'your browser'],
  ['none at all', '', 'your browser'],
]) eq(see(ua), [null, false, open], name);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
