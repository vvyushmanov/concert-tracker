'use client';

/**
 * A field for a country, with a list that narrows down while one types (#361): nobody has to guess what it is
 * called here. "England" finds the United Kingdom, and its name in the browser's language finds it, too.
 * The list pushes down what follows it, so that a phone's keyboard hides neither.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { countryCalled, findCountries } from '@/lib/countryNames';

const SHOWN = 6;

/** What the browser's own language calls a country. Only asked once somebody types. */
function namesInOwnLanguage(): (code: string) => string | undefined {
  try {
    const own = new Intl.DisplayNames([navigator.language], { type: 'region', fallback: 'none' });
    return (code) => own.of(code.toUpperCase());
  } catch {
    return () => undefined;
  }
}

interface Props {
  label: string;
  button: ReactNode;
  placeholder: string;
  disabled: boolean;
  /** Gets the name that was picked, or what was typed. True: it was added. */
  onAdd: (text: string) => Promise<boolean>;
}

export default function CountryField({ label, button, placeholder, disabled, onAdd }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  /** Which of the list the arrow keys are at. */
  const [at, setAt] = useState(-1);
  const [unclear, setUnclear] = useState(false);
  const typing = text !== '';
  const inOwn = useMemo(() => (typing ? namesInOwnLanguage() : undefined), [typing]);
  const found = useMemo(() => findCountries(text, SHOWN, inOwn), [text, inOwn]);
  const listed = open && found.length > 0;
  // The field may be at the foot of the screen, with the setup's bar below it
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (listed) list.current?.scrollIntoView({ block: 'nearest' });
  }, [listed, found.length]);

  const type = (typed: string) => {
    setText(typed);
    setOpen(true);
    setAt(-1);
    setUnclear(false);
  };
  const add = async (country: string) => {
    if (disabled) return;
    setOpen(false);
    setAt(-1);
    if (await onAdd(country)) type('');
    input.current?.focus({ preventScroll: true });
  };
  const submit = () => {
    const typed = text.trim();
    if (!typed) return;
    if (listed && at >= 0) return add(found[at].name);
    // As it was typed: it may also be the name a country is stored under
    if (countryCalled(typed) || found.length === 0) return add(typed);
    if (found.length === 1) return add(found[0].name);
    setOpen(true);
    setUnclear(true);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && listed) {
      e.preventDefault();
      setOpen(false);
      setAt(-1);
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && found.length > 0) {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setAt(listed ? (at === -1 && step === -1 ? found.length - 1 : (at + step + found.length) % found.length) : 0);
      setOpen(true);
    }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <label htmlFor={`${id}-input`} className="block text-sm font-semibold text-gray-900 dark:text-gray-100">{label}</label>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <input ref={input} id={`${id}-input`} role="combobox" aria-autocomplete="list" aria-expanded={listed} aria-controls={listed ? `${id}-list` : undefined}
          aria-activedescendant={listed && at >= 0 ? `${id}-${found[at].code}` : undefined}
          value={text} onChange={(e) => type(e.target.value)} onKeyDown={onKeyDown} maxLength={100} autoComplete="off" autoCorrect="off" spellCheck={false} placeholder={placeholder}
          className="min-h-[44px] min-w-0 flex-1 basis-52 rounded-md border border-gray-400 bg-white px-3 text-base text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-100 dark:placeholder:text-gray-300" />
        <button type="submit" disabled={disabled || !text.trim()} className="min-h-[44px] rounded-md bg-blue-700 px-5 text-sm font-semibold text-white hover:bg-blue-800 disabled:bg-gray-200 disabled:text-gray-600 dark:disabled:bg-gray-700 dark:disabled:text-gray-300">{button}</button>
      </div>
      <p role="status" className="text-sm text-gray-700 dark:text-gray-300">{unclear && <span className="mt-2 block">Several countries fit. Pick one from the list.</span>}</p>
      {listed && (
        <ul ref={list} id={`${id}-list`} role="listbox" aria-label="Countries that fit" className="mt-2 scroll-mb-24 divide-y divide-gray-200 overflow-hidden rounded-md border border-gray-300 dark:divide-gray-700 dark:border-gray-600">
          {found.map((c, i) => (
            <li key={c.code} id={`${id}-${c.code}`} role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => add(c.name)}
              className={`flex min-h-[44px] cursor-pointer flex-wrap items-center gap-x-2 px-3 py-2 text-base text-gray-900 dark:text-gray-100 ${i === at ? 'bg-blue-100 dark:bg-blue-900' : 'hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
              {c.name}
              {c.as && <span className="text-sm text-gray-600 dark:text-gray-300">{c.as}</span>}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
