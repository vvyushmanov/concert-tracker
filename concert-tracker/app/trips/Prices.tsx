'use client';

/** A price in the currency it was paid in (#391): the field for it, and the list of currencies of all such fields of a trip. */
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { CURRENCIES, currencyName, offered, parseMoney, type Money, type Rates } from '@/lib/currencies';
import { field } from './styles';

interface Prices {
  /** Of the trip and of home: their currencies are offered, too. */
  countries: string[];
  own: string[];
  /** To the user's own ones. */
  add: (currency: string) => void;
  /** What a new price begins with: as the last one that was entered. */
  usual: string;
  /** One was entered in this. */
  used: (currency: string) => void;
  rates: Rates | undefined;
}
const Context = createContext<Prices>({ countries: [], own: [], add: () => {}, usual: 'EUR', used: () => {}, rates: undefined });
export const usePrices = (): Prices => useContext(Context);

export function PricesProvider({ countries, own: stored, usual, rates, onProblem, children }: Omit<Prices, 'add' | 'used'> & { onProblem: (text: string) => void; children: ReactNode }) {
  const [added, setAdded] = useState<string[]>([]);
  const [last, setLast] = useState<string | null>(null);
  const value = useMemo(() => ({
    countries, usual: last ?? usual, used: setLast, rates, own: [...stored, ...added.filter((c) => !stored.includes(c))],
    // When it can't be kept, it is there until the page is left
    add: (currency: string) => {
      setAdded((list) => [...list.filter((c) => c !== currency), currency]);
      fetch('/api/settings/currencies', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currency, own: true }) })
        .then((res) => res.ok, () => false)
        .then((ok) => { if (!ok) onProblem(`${currencyName(currency)} could not be added to your currencies. You can still use it for this trip.`); });
    },
  }), [countries, usual, last, rates, stored, added, onProblem]);
  return <Context value={value}>{children}</Context>;
}

/** What is typed, before it is a price. */
export interface Typed {
  amount: string;
  currency: string;
}
export const typed = (price: Money | null, usual: string): Typed => ({ amount: price ? String(price.amount) : '', currency: price?.currency ?? usual });
/** Undefined: nothing was typed. Null: that is no price. */
export const priceIn = ({ amount, currency }: Typed): Money | null | undefined => (amount.trim() === '' ? undefined : parseMoney({ amount: Number(amount), currency }));

/** `name`: of the amount. */
export function PriceField({ name, value, onChange, required = false }: { name: string; value: Typed; onChange: (next: Typed) => void; required?: boolean }) {
  const { countries, own, add } = usePrices();
  const list = offered(countries, own, value.currency);
  const others = CURRENCIES.filter((c) => !list.includes(c)).map((code) => ({ code, name: currencyName(code) })).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3">
      <label className="grid min-w-0 content-end gap-1 text-sm">
        {name}
        <input type="number" inputMode="decimal" min={0} step="any" required={required} value={value.amount} onChange={(e) => onChange({ ...value, amount: e.target.value })} className={field} />
      </label>
      <label className="grid min-w-0 content-end gap-1 text-sm">
        Currency
        <select
          value={value.currency} className={field}
          onChange={({ target: { value: currency } }) => {
            if (!list.includes(currency)) add(currency);
            onChange({ ...value, currency });
          }}
        >
          {list.map((code) => <option key={code} value={code}>{code}, {currencyName(code)}</option>)}
          <optgroup label="Add to your currencies">
            {others.map((c) => <option key={c.code} value={c.code}>{c.name}, {c.code}</option>)}
          </optgroup>
        </select>
      </label>
    </div>
  );
}
