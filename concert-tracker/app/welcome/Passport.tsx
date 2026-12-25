'use client';

/** The setup's last step (#359): the passport, and at once what it means for the countries they chose. Saved as soon as it is chosen; the rest of it is in the settings (Visas.tsx). */
import { useRef, useState } from 'react';
import RulesFrom from '@/app/trips/RulesFrom';
import type { PassportQuestion } from '@/lib/setupMore';
import { isSchengen, ruleText, SCHENGEN, type Word } from '@/lib/trips/visas';
import type { VisaPage } from '@/lib/trips/visaSettings';
import { useBeforeNext } from './beforeNext';

/** What one has to do something about comes first. */
const ORDER: Word[] = ['visa', 'evisa', 'refused', 'unknown', 'eta', 'arrival', 'free'];

export default function Passport({ passports, countries }: PassportQuestion) {
  const [chosen, setChosen] = useState('');
  /** What the stored passport means. It stays when another couldn't be saved. */
  const [mine, setMine] = useState<VisaPage['mine']>(null);
  const [state, setState] = useState<'saving' | 'saved' | 'failed' | null>(null);
  /** One request after another, or an older one could arrive last. */
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));
  const newest = useRef(0);
  /** What is stored: back to it when a choice couldn't be, or the same one couldn't be chosen again. */
  const stored = useRef('');

  const save = (passport: string) => {
    const number = ++newest.current;
    setChosen(passport);
    setState('saving');
    queue.current = queue.current.then(async () => {
      const r = await fetch('/api/settings/visas', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passport, own: {} }) }).catch(() => null);
      const page: VisaPage | null = r?.ok ? await r.json().catch(() => null) : null;
      if (page) {
        stored.current = passport;
        setMine(page.mine);
      }
      if (number === newest.current) {
        setChosen(stored.current);
        setState(page ? 'saved' : 'failed');
      }
      return page !== null;
    });
  };
  // Whoever goes on at once takes it with them, or hears that it didn't work.
  useBeforeNext(state === 'saving' ? () => queue.current : null);

  const entries = new Map([...(mine?.more ?? []), ...(mine?.rows ?? [])].map((e) => [e.area, e]));
  const words = new Map<Word, string[]>();
  for (const { code, name } of mine ? countries : []) {
    const entry = entries.get(code) ?? (isSchengen(code) ? entries.get(SCHENGEN) : undefined);
    // Its own country is in no passport's rules
    const word = entry?.home || code === chosen ? 'free' : entry?.rule.word ?? 'unknown';
    words.set(word, [...(words.get(word) ?? []), name]);
  }
  return (
    <section aria-labelledby="passport-title" className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
      <h2 id="passport-title" className="text-lg font-semibold">Where do you need a visa?</h2>
      <p id="passport-about" className="mt-2 text-sm">Your trips then say so, and by when to apply. Only the country of your passport, no numbers and no dates.</p>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Only you see it: no friend and no admin does. It is stored encrypted, but can be read in a backup you make for yourself.</p>
      <label htmlFor="passport" className="mt-4 block text-sm font-semibold">Your passport</label>
      <select id="passport" value={chosen} onChange={(e) => save(e.target.value)} aria-describedby="passport-about" className="mt-1.5 min-h-[44px] w-full rounded-md border border-gray-300 bg-white px-3 text-base text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 sm:w-auto">
        {chosen === '' && <option value="">Choose a country</option>}
        {passports.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
      </select>
      <div role="status">
        {mine && state !== 'saving' && (
          <dl aria-label="Your countries" className="mt-4 space-y-2 text-sm">
            {ORDER.filter((word) => words.has(word)).map((word) => (
              <div key={word}>
                <dt className="font-semibold">{ruleText({ word, days: null })}</dt>
                <dd className="text-gray-700 dark:text-gray-300">{words.get(word)!.join(', ')}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {state === 'failed' && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">Couldn&rsquo;t save. Choose it again.</p>}
      {mine && state !== 'saving' && <RulesFrom passport={mine.info} className="mt-4" />}
    </section>
  );
}
