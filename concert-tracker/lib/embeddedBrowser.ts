/**
 * Is this page open in a browser inside another app (#360)? Google signs hardly anybody in there. Pure;
 * what the page itself can see is asked in app/components/OpenInBrowser.tsx.
 *
 * Telegram's can't be told by this: on an iPhone it calls itself Safari, on Android Chrome. It gives its
 * pages an object of its own (TelegramWebviewProxy), and only that shows it.
 */
const APPS: [name: string, sign: RegExp][] = [
  ['Telegram', /\bTelegram-Android\//], // what a bot opens; a link in a chat doesn't have it
  ['Instagram', /\bInstagram\b/],
  ['Threads', /\bBarcelona\b/],
  ['Messenger', /\bFBAN\/Messenger|\bFB_IAB\/(MESSENGER|Orca)/i],
  ['Facebook', /\bFBA[NV]\/|\bFB_IAB\/|\bMetaIAB\b/],
  ['WhatsApp', /\b(WAiOS|WA4A)\//],
  ['TikTok', /\bmusical_ly|\btrill_|\bBytedanceWebview/i],
  ['Snapchat', /\bSnapchat\b/],
  ['LinkedIn', /\bLinkedInApp\b/],
  ['X', /\bTwitter/],
  ['WeChat', /\bMicroMessenger\//],
  ['LINE', /\bLine\//],
];

/** The app's name; null if it gives none away. */
export const appOf = (userAgent: string): string | null => APPS.find(([, sign]) => sign.test(userAgent))?.[0] ?? null;

/**
 * Some app, though not which: Android marks it with "wv", and on an iPhone "Safari" is missing. That is
 * also so for a page on the iPhone's home screen: ask that first.
 */
export const isEmbedded = (userAgent: string): boolean => /\bAndroid\b[^)]*;\s*wv\)/.test(userAgent) || /\b(iPhone|iPod|iPad)\b(?!.*\bSafari\/)/.test(userAgent);

/** What to open it in instead. */
export const realBrowser = (userAgent: string): string => (/\b(iPhone|iPod|iPad)\b/.test(userAgent) ? 'Safari' : /\bAndroid\b/.test(userAgent) ? 'Chrome' : 'your browser');
