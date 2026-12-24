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

/** What was typed into a field, where the cursor stood, and what the server had sent in it. */
interface Typed {
  field: TextField;
  text: string;
  cursor: [number | null, number | null];
  sent: string;
}

/**
 * What was typed before now, and the button clicked, if the last click was on one. Later input isn't kept.
 * The text is kept too: a page drawn anew before typeAgain() (a list as long as it was before a reload)
 * empties its fields.
 */
export function takeEarlyInput(): { button: HTMLButtonElement | null; typed: Typed[] } {
  const w = window as typeof window & { earlyInput?: Kept };
  const kept = w.earlyInput;
  if (!kept) return { button: null, typed: [] };
  window.removeEventListener('click', kept.click, true);
  window.removeEventListener('input', kept.input, true);
  delete w.earlyInput;
  const typed = Array.from(kept.fields).filter(isTextField);
  return {
    button: kept.button ?? null,
    typed: typed.map((field) => ({ field, text: field.value, cursor: [field.selectionStart, field.selectionEnd], sent: field.defaultValue })),
  };
}

/**
 * Tells React the text of a field, as if it were typed now. It took over what stood there, and ignores an
 * `input` event with the text it knows. So it is told of another one first (it sees what is set on the
 * field itself), and the right one is set behind its back.
 */
export function typeAgain({ field, text, cursor, sent }: Typed): void {
  // The page has it already (React keeps its text here), or it was deleted again.
  if (text === field.defaultValue) return;
  // Typed on since then: the page has that.
  if (field.value !== text && field.value !== sent) return;
  field.value = text ? '' : ' ';
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text);
  // Null for a date or a number: they have no cursor to put back.
  if (cursor[0] !== null) field.setSelectionRange(...cursor);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
