/** What the sign-in page and an invitation say when the way to Google or Spotify ended without a session (lib/oauth/flow.ts). */
const NAMES: Record<string, string> = { google: 'Google', spotify: 'Spotify' };

/** Null: nothing went wrong, or somebody has changed the address. */
export function problemText(problem: unknown, provider: unknown): string | null {
  if (typeof problem !== 'string' || typeof provider !== 'string' || !Object.hasOwn(NAMES, provider)) return null;
  const name = NAMES[provider];
  switch (problem) {
    case 'unknown': return `Nobody here has connected this ${name} account yet. Sign in with your username and password this once: the settings open, and you connect ${name} there. New here? Ask for an invitation.`;
    case 'denied': return `You didn't allow it on ${name}'s page.`;
    case 'refused': return provider === 'spotify'
      ? "Spotify refused. It lets in only the few people the owner of this server has put on a list there. Ask them, or use Google."
      : "Google refused: this server's app ID or secret is wrong.";
    case 'failed': return `Signing in with ${name} didn't work. Try again.`;
    case 'late': return `That took too long. Try again. If you were invited, open the invitation again.`;
    case 'name': return 'Somebody has this name already. Pick another one.';
    case 'length': return 'The name needs 3 to 100 characters.';
    default: return null;
  }
}
