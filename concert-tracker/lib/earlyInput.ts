/**
 * A page can be looked at a moment before React runs it, and a click on a button in that
 * moment did nothing (#147), nor did text typed into a field: it stood there, unknown to the
 * page, until the field was drawn anew without it (#199). KEEP_EARLY_INPUT is the first script
 * of every page: it keeps the button that was clicked last and the fields that were typed into.
 * AppShell takes them once the page works.
 *
 * The click: the script is ahead of React (capture, on the window) and hides it: React listens
 * before it has the whole page, and would drop a click it can't place yet. Enter in a form
 * is a click on its button too. Without preventDefault() the browser would send the form
 * itself, with what was typed in the address.
 */
export const KEEP_EARLY_INPUT = `(function (kept) {
  addEventListener('click', kept.click = function (e) {
    if (!(kept.button = e.target.closest('button'))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  addEventListener('input', kept.input = function (e) { kept.fields.add(e.target); }, true);
})(window.earlyInput = { fields: new Set() })`;

interface Kept {
  click: (e: MouseEvent) => void;
  input: (e: Event) => void;
  button?: HTMLButtonElement | null;
  fields: Set<EventTarget>;
}

type TextField = HTMLInputElement | HTMLTextAreaElement;
/** A choice (a checkbox, a radio button, a list) isn't text: React compares it in another way. */
const isTextField = (el: EventTarget): el is TextField =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'file'].includes(el.type));

/** The fields typed into before now, and the button clicked, if the last click was on one. Later input isn't kept. */
export function takeEarlyInput(): { button: HTMLButtonElement | null; fields: TextField[] } {
  const w = window as typeof window & { earlyInput?: Kept };
  const kept = w.earlyInput;
  if (!kept) return { button: null, fields: [] };
  window.removeEventListener('click', kept.click, true);
  window.removeEventListener('input', kept.input, true);
  delete w.earlyInput;
  return { button: kept.button ?? null, fields: Array.from(kept.fields).filter(isTextField) };
}

/**
 * Tells React the text of a field, as if it were typed now. It took over what stood there, and ignores an
 * `input` event with the text it knows. So it is told of another one first (it sees what is set on the
 * field itself), and the right one is set behind its back.
 */
export function typeAgain(field: TextField): void {
  const { value, selectionStart, selectionEnd } = field;
  // Typed and deleted again, or typed a moment later: the page has that text. React keeps it here.
  if (value === field.defaultValue) return;
  field.value = value ? '' : ' ';
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
  // Null for a date or a number: they have no cursor to put back.
  if (selectionStart !== null) field.setSelectionRange(selectionStart, selectionEnd);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
