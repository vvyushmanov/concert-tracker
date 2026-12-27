'use client';

/** Which airports flights are looked for from and to (#417): chosen once for the way there and the way back, and kept when the days change. */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { End } from '@/lib/trips/cheaperDays';
import type { NamedAirport, Picked } from '@/lib/trips/airportPairs';
import { quiet } from './styles';

interface Airports {
  home: Picked | undefined;
  /** By CityNormalized.id. */
  city: Record<number, Picked>;
  pickHome: (next: Picked) => void;
  pickCity: (id: number, next: Picked) => void;
  /** All of home and of this city. */
  pickAll: (cityId: number) => void;
  /** Says how the flights for this way are opened; gives back what ends that. */
  onOpen: (end: End, open: () => void) => () => void;
  open: (end: End) => void;
}
const nothing = () => {};
const Context = createContext<Airports>({ home: undefined, city: {}, pickHome: nothing, pickCity: nothing, pickAll: nothing, onOpen: () => nothing, open: nothing });
export const useAirports = (): Airports => useContext(Context);

export function AirportsProvider({ children }: { children: ReactNode }) {
  const [home, pickHome] = useState<Picked>();
  const [city, setCity] = useState<Record<number, Picked>>({});
  const openers = useRef<Partial<Record<End, () => void>>>({});
  const onOpen = useCallback((end: End, open: () => void) => {
    openers.current[end] = open;
    return () => { if (openers.current[end] === open) delete openers.current[end]; };
  }, []);
  const value = useMemo(() => {
    const pickCity = (id: number, next: Picked) => setCity((now) => ({ ...now, [id]: next }));
    return { home, city, pickHome, pickCity, pickAll: (id: number) => { pickHome('all'); pickCity(id, 'all'); }, onOpen, open: (end: End) => openers.current[end]?.() };
  }, [home, city, onOpen]);
  return <Context value={value}>{children}</Context>;
}

/** `codes`: those picked. `own`: what is left when all are taken away at once. */
export function PickAirports({ name, list, codes, own, onPick }: { name: string; list: NamedAirport[]; codes: string[]; own: string; onPick: (next: Picked) => void }) {
  const all = [...(list.some((a) => a.code === own) ? [] : [{ code: own, name: '', km: null }]), ...list];
  const isAll = all.every((a) => codes.includes(a.code));
  const toggle = (code: string) => onPick(codes.includes(code) ? codes.filter((c) => c !== code) : [...codes, code]);
  return (
    <details className="min-w-0 rounded-lg border border-gray-400 px-3 text-sm dark:border-gray-500">
      <summary className="min-h-[44px] cursor-pointer break-words py-3">{name}: <b className="font-semibold">{codes.join(', ') || 'none'}</b> <span className={quiet}>({codes.length} of {all.length})</span></summary>
      <fieldset className="pb-1">
        <legend className="sr-only">{name}</legend>
        {all.length > 2 && <Check checked={isAll} onChange={() => onPick(isAll ? [own] : 'all')}><b className="font-semibold">All</b></Check>}
        {all.map((a) => <Check key={a.code} checked={codes.includes(a.code)} onChange={() => toggle(a.code)}>{[a.code, a.name].filter(Boolean).join(', ')}{a.km !== null && <span className={quiet}> · {a.km} km</span>}</Check>)}
      </fieldset>
    </details>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: () => void; children: ReactNode }) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-center gap-3">
      <input type="checkbox" checked={checked} onChange={onChange} className="h-5 w-5 flex-none" />
      <span className="min-w-0 break-words">{children}</span>
    </label>
  );
}
