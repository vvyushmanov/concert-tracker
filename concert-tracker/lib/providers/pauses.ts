/** Why a provider is left alone, out of what ProviderCooldown says about it. */
export type PauseReason =
  /** Its limit is reached: there is no more until a certain time, or until somebody pays. */
  | 'limit'
  /** It doesn't take our key. */
  | 'key'
  /** It is down, or answers with errors. */
  | 'failures';

export function whyPaused(reason: string): PauseReason {
  if (/\bHTTP (402|429)\b|quota/i.test(reason)) return 'limit';
  // Not any 403: the cover archive has no key, and gives one now and then (coverArt.ts)
  return reason.startsWith('refused: ') ? 'key' : 'failures';
}
