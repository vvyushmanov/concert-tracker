'use client';

/** Settings: the user's passport, and what they say themselves about visas (#219). Saved as soon as it is chosen. */
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Shapes } from '@/app/components/Waiting';
import { concertDayKey, parseDayKey } from '@/lib/concertDates';
import { MAX_WEEKS, ruleText, SCHENGEN, weeksFor, type Entry, type Own, type OwnRules, type Say } from '@/lib/trips/visas';
import type { VisaPage } from '@/lib/trips/visaSettings';
import RulesFrom from '../trips/RulesFrom';

const field = 'min-h-[44px] rounded-md border border-gray-300 bg-white px-3 text-base text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100';
const label = 'block text-sm font-semibold text-gray-700 dark:text-gray-300';
const SAY_TEXT: [Say, string][] = [
  ['rules', 'As the rules say'], ['have', 'I have a visa'], ['applied', 'I have applied for a visa'], ['free', 'I need no visa'], ['visa', 'I need a visa'], ['no', 'I won’t go there'],
];

interface Mine {
  passport: string;
  own: OwnRules;
}

/** `settled`: what is above this section has its full height. */
export default function Visas({ settled }: { settled: boolean }) {
  const router = useRouter();
  const [page, setPage] = useState<VisaPage | null>(null);
  /** Countries that were added here: they are kept once something is said of them. */
  const [added, setAdded] = useState<string[]>([]);
  const [message, setMessage] = useState<{ error?: boolean; text: string; undo?: Mine } | null>(null);
  /** The trips behind this page show it: "Saved." waits for that, as in TripLimits. */
  const [refreshing, startRefresh] = useTransition();
  /** One request after another, or an older one could arrive last. */
  const queue = useRef(Promise.resolve());
  const newest = useRef(0);

  const ask = (method: 'GET' | 'PUT' | 'DELETE', body?: Mine): Promise<VisaPage | null> =>
    fetch('/api/settings/visas', { method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
      .then((r) => (r.ok ? r.json() : null), () => null);

  useEffect(() => {
    ask('GET').then((p) => (p ? setPage(p) : setMessage({ error: true, text: "Couldn't load your passport. Reload the page." })));
  }, []);
  // The link on a trip leads here, as in TripLimits
  const there = page !== null && settled;
  useEffect(() => {
    if (there && window.location.hash === '#visas') document.getElementById('visas')?.scrollIntoView();
  }, [there]);

  /** null: all of it is deleted. */
  const save = (next: Mine | null, said = 'Saved.', undo?: Mine) => {
    const number = ++newest.current;
    setMessage(null);
    if (next && page?.mine) setPage({ ...page, mine: { ...page.mine, ...next } });
    queue.current = queue.current.then(async () => {
      const answer = next ? await ask('PUT', next) : await ask('DELETE');
      if (number !== newest.current) return; // another one follows
      if (answer) {
        setPage(answer);
        setMessage({ text: said, undo });
        startRefresh(() => router.refresh());
      } else {
        // What is stored, instead of what isn't
        const stored = await ask('GET');
        if (number !== newest.current) return;
        if (stored) setPage(stored);
        setMessage({ error: true, text: "Couldn't save. Try again." });
      }
    });
  };

  const mine = page?.mine ?? null;
  const say = (area: string, own: Own) => save({ passport: mine!.passport, own: { ...mine!.own, [area]: own } });
  const forget = () => {
    setAdded([]);
    save(null, 'Your passport and visas are deleted.', { passport: mine!.passport, own: mine!.own });
  };
  const known = new Set(mine?.rows.map((r) => r.area));
  const rows = mine ? [...mine.rows, ...added.filter((code) => !known.has(code)).flatMap((code) => mine.more.find((m) => m.area === code) ?? [])] : [];
  const more = mine?.more.filter((m) => !added.includes(m.area)) ?? [];

  return (
    <section id="visas" aria-labelledby="visas-title" className="mb-6 rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">
      <h2 id="visas-title" className="text-lg font-semibold">Visas</h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
        Your trips say what they take at the borders, and by when to apply. Only you see this: no friend and no admin does, and it is stored encrypted.
      </p>
      {!page && !message && <div className="mt-4"><Shapes className="h-[4.375rem] sm:max-w-xs">Loading your passport…</Shapes></div>}
      {page && (
        <div className="mt-4">
          {page.lost && <p role="alert" className="mb-4 text-sm text-red-700 dark:text-red-400">What you had set here can&rsquo;t be read any more. Choose it again.</p>}
          <label htmlFor="passport" className={label}>Your passport</label>
          <select id="passport" value={mine?.passport ?? ''} onChange={(e) => save({ passport: e.target.value, own: mine?.own ?? {} })} className={`${field} mt-1.5 w-full sm:w-auto`}>
            {!mine && <option value="">Choose a country</option>}
            {page.passports.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
          </select>
        </div>
      )}
      {mine && (
        <>
          <ul aria-label="Countries" className="mt-5 divide-y divide-gray-200 border-y border-gray-200 dark:divide-gray-700 dark:border-gray-700">
            {rows.map((row) => <Country key={`${mine.passport} ${row.area}`} row={{ ...row, own: mine.own[row.area] ?? null }} onSay={(own) => say(row.area, own)} />)}
          </ul>
          <label htmlFor="more-countries" className={`${label} mt-5`}>Another country</label>
          <select id="more-countries" value="" onChange={(e) => setAdded([...added, e.target.value])} className={`${field} mt-1.5 w-full sm:w-auto`}>
            <option value="">Choose a country</option>
            {more.map((m) => <option key={m.area} value={m.area}>{m.name}</option>)}
          </select>
          <RulesFrom passport={mine.info} className="mt-5" />
          <button type="button" onClick={forget} className="mt-3 min-h-[44px] rounded-md border border-gray-300 px-4 text-sm font-medium text-red-700 hover:bg-gray-50 dark:border-gray-600 dark:text-red-400 dark:hover:bg-gray-700">
            Delete my passport and visas
          </button>
        </>
      )}
      <p role="status" className={`text-sm ${message ? 'mt-3' : ''} ${message?.error ? 'text-red-700 dark:text-red-400' : 'text-gray-700 dark:text-gray-300'}`}>
        {!refreshing && message?.text}
        {!refreshing && message?.undo && <> <button type="button" onClick={() => save(message.undo!)} className="min-h-[44px] px-1 font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">Undo</button></>}
      </p>
    </section>
  );
}

function Country({ row, onSay }: { row: Entry; onSay: (own: Own) => void }) {
  const id = useId();
  const { area, name, rule, own, home } = row;
  /** "I have a visa" says nothing without its last day: it is stored with that. */
  const [asks, setAsks] = useState(false);
  /** A date that isn't one yet. Null: the one that is stored. */
  const [draft, setDraft] = useState<string | null>(null);
  const choice: Say = asks ? 'have' : own?.say ?? 'rules';
  const weeks = asks || choice === 'free' || choice === 'applied' || choice === 'no' || home ? null : weeksFor(row);
  const [typed, setTyped] = useState<string | null>(null);

  const choose = (say: Say) => {
    setAsks(say === 'have');
    setDraft(null);
    if (say !== 'have') onSay({ say, until: null, weeks: own?.weeks ?? null });
  };
  const saveUntil = (key: string) => {
    const day = parseDayKey(key);
    if (day === null || day < 0) return setDraft(key); // half a date
    setDraft(null);
    setAsks(false);
    onSay({ say: 'have', until: day, weeks: own?.weeks ?? null });
  };
  const saveWeeks = () => {
    const n = Number(typed);
    if (typed !== null && typed.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= MAX_WEEKS && n !== weeks) onSay({ say: own?.say ?? 'rules', until: own?.until ?? null, weeks: n });
    setTyped(null);
  };

  return (
    <li className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0">
        <label htmlFor={`${id}-say`} className="font-semibold">{name}</label>
        <p className="text-sm text-gray-600 dark:text-gray-400">{home ? (area === SCHENGEN ? 'You live in one of them' : 'You live there') : ruleText(rule)}</p>
      </div>
      <div className="grid content-start gap-2">
        <select id={`${id}-say`} value={choice} onChange={(e) => choose(e.target.value as Say)} className={`${field} w-full`}>
          {SAY_TEXT.map(([say, text]) => <option key={say} value={say}>{text}</option>)}
        </select>
        {choice === 'have' && (
          <label className="flex flex-wrap items-center gap-2 text-sm">
            until
            <input type="date" value={draft ?? (own?.until != null ? concertDayKey(own.until) : '')} onChange={(e) => saveUntil(e.target.value)} onBlur={() => setDraft(null)} className={`${field} min-w-0 flex-1 dark:[color-scheme:dark]`} aria-label={`${name}: the visa is valid until`} />
          </label>
        )}
        {weeks !== null && (
          <label className="flex flex-wrap items-center gap-2 text-sm">
            apply
            <input
              type="number" inputMode="numeric" min={0} max={MAX_WEEKS} value={typed ?? String(weeks)} aria-label={`${name}: weeks before the trip to apply`} className={`${field} w-20`}
              onChange={(e) => setTyped(e.target.value)} onBlur={saveWeeks} onKeyDown={(e) => e.key === 'Enter' && saveWeeks()}
            />
            weeks before
          </label>
        )}
      </div>
    </li>
  );
}
