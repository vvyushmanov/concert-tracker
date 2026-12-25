/** What the way back from Google says (lib/oauth/flow.ts). */
export const ENDED: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Google is connected. You can sign in with it from now on.' },
  denied: { ok: false, text: "You didn't allow it on Google's page, so nothing was connected." },
  refused: { ok: false, text: "Google refused: this server's app ID or secret is wrong." },
  taken: { ok: false, text: 'This Google account signs in as somebody else here. Disconnect it there first.' },
  failed: { ok: false, text: "Connecting didn't work. Try again." },
};
