/**
 * A page can be looked at a moment before React runs it, and a click on a button in that
 * moment did nothing (#147). KEEP_EARLY_CLICK is the first script of every page: it keeps
 * the button that was clicked last. AppShell takes it once the buttons work.
 *
 * It is ahead of React (capture, on the window) and hides the click from it: React listens
 * before it has the whole page, and would drop a click it can't place yet. Enter in a form
 * is a click on its button too. Without preventDefault() the browser would send the form
 * itself, with what was typed in the address.
 */
export const KEEP_EARLY_CLICK = `addEventListener('click', window.keepClick = function (e) {
  if (!(keepClick.button = e.target.closest('button'))) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true)`;

type KeepClick = ((e: MouseEvent) => void) & { button?: HTMLButtonElement | null };

/** The button clicked before now, if the last click was on one. Later clicks aren't kept. */
export function takeEarlyClick(): HTMLButtonElement | null {
  const w = window as typeof window & { keepClick?: KeepClick };
  if (!w.keepClick) return null;
  const { keepClick } = w;
  window.removeEventListener('click', keepClick, true);
  delete w.keepClick;
  return keepClick.button ?? null;
}
