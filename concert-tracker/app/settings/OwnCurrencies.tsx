'use client';

/** Settings: the currencies a price of a trip can be entered in, besides those everybody has (#391). Saved as soon as one is chosen. */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { ALWAYS, CURRENCIES, currencyName } from '@/lib/currencies';

export default function OwnCurrencies({ stored, field, label }: { stored: string[]; field: string; label: string }) {
  const router = useRouter();
  const [own, setOwn] = useState(stored);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const select = useRef<HTMLSelectElement>(null);
  const others = CURRENCIES.filter((c) => !own.includes(c) && !(ALWAYS as readonly string[]).includes(c))
    .map((code) => ({ code, name: currencyName(code) })).sort((a, b) => a.name.localeCompare(b.name));

  const change = async (currency: string, isOwn: boolean) => {
    setMessage(null);
    const r = await fetch('/api/settings/currencies', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currency, own: isOwn }) }).catch(() => null);
    const next = r?.ok ? (await r.json().catch(() => null))?.currencies : null;
    if (!Array.isArray(next)) return setMessage({ error: true, text: "Couldn't save. Try again." });
    setOwn(next);
    setMessage({ error: false, text: `${currencyName(currency)} ${isOwn ? 'added' : 'removed'}.` });
    if (!isOwn) select.current?.focus(); // the button is gone
    router.refresh(); // a trip behind this page has the list, too
  };

  return (
    <div>
      <label htmlFor="own-currency" className={label}>Your currencies</label>
      <p id="own-currency-about" className="mt-1 text-sm text-gray-600 dark:text-gray-400">A price of a trip can be entered in euros, dollars, pounds, the money of the countries it goes to, and these.</p>
      {own.length > 0 && (
        <ul aria-label="Your currencies" className="mt-2 flex flex-wrap gap-2">
          {own.map((code) => (
            <li key={code} className="flex items-center rounded-md border border-gray-300 pl-3 text-sm dark:border-gray-600">
              {currencyName(code)}, {code}
              <button type="button" onClick={() => change(code, false)} aria-label={`Remove ${currencyName(code)}`} className="flex h-11 w-11 items-center justify-center rounded-md hover:bg-gray-100 dark:hover:bg-gray-700">
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <select ref={select} id="own-currency" aria-describedby="own-currency-about" value="" onChange={(e) => change(e.target.value, true)} className={`${field} max-w-full`}>
        <option value="" disabled>Add a currency</option>
        {others.map((c) => <option key={c.code} value={c.code}>{c.name}, {c.code}</option>)}
      </select>
      <p role="status" className={`text-sm ${message ? 'mt-2' : ''} ${message?.error ? 'text-red-700 dark:text-red-400' : 'text-gray-700 dark:text-gray-300'}`}>{message?.text}</p>
    </div>
  );
}
