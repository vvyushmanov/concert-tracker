/**
 * What the user has done about suggested artists since this tab was loaded (#243). Back brings a page up as it was
 * loaded, with the line they closed and the artist they said no to: both leave out what is in here. In the browser only.
 */
export const seenHints = new Set<number>();
/** Followed, or not interested. */
export const answeredHints = new Set<number>();
/** On the sign-in page: signing out doesn't load the tab anew, and the next user has answers of their own. */
export function forgetHints() {
  seenHints.clear();
  answeredHints.clear();
}
