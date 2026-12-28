'use client';

/**
 * Settings: which new concerts a message after a crawl is about (#9). The concerts page
 * stays as wide as it is; this is for what matters most. Every choice is saved at once.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Waiting from '@/app/components/Waiting';
import { KM_OPTIONS, onlyFavorites, type NewsRules } from '@/lib/newsRules';
import type { NewsSettings } from '@/lib/newsDigest';
import TelegramSwitch from './TelegramSwitch';

const OTHERS: [NewsRules['others'], string, string][] = [
  ['all', 'All of them', 'Every new concert on your list.'],
  ['none', 'None', 'Only your favorites.'],
  // The last one: what it asks for follows right below.
  ['some', 'Only some', 'By country, by distance, or both: one of the two is enough.'],
];
/** Chosen first when distance is switched on. */
const FIRST_KM = 1000;
const kmLabel = (km: number) => `${km.toLocaleString('en-US')} km`;

const choice = 'flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md px-2 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-700/50';
const box = 'mt-0.5 h-5 w-5 flex-none accent-blue-600';
const link = 'font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400';

/** `brief`: only where the message comes, for the setup of the first sign-in (#198). */
export default function NotificationsTab({ onHomeCity, brief = false }: { onHomeCity?: () => void; brief?: boolean }) {
  const [info, setInfo] = useState<NewsSettings | null>(null);
  /** As chosen on screen; the server follows. */
  const [rules, setRules] = useState<NewsRules | null>(null);
  const [failed, setFailed] = useState<'load' | 'save' | null>(null);
  /** Chosen and not sent yet. Only that is sent: another page may have changed the rest. `{}`: only ask. */
  const wanted = useRef<Partial<NewsRules> | null>(null);
  const known = useRef<NewsSettings | null>(null);
  const queue = useRef<Promise<void> | null>(null);

  // Asking and saving in one queue: the last choice wins, and no answer is older than what is on screen.
  // Done when the queue is empty.
  const ask = useCallback((part: Partial<NewsRules>): Promise<void> => {
    const work = async () => {
      while (wanted.current) {
        const sent: Partial<NewsRules> = wanted.current;
        wanted.current = null;
        const asks = Object.keys(sent).length === 0;
        try {
          const r = await fetch('/api/settings/news', asks ? undefined : { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          known.current = await r.json();
        } catch {
          setFailed((before) => before ?? (asks ? 'load' : 'save'));
          if (!asks) wanted.current ??= {}; // what does the server have now?
        }
      }
      setInfo(known.current);
      setRules(known.current?.rules ?? null);
      queue.current = null;
    };
    wanted.current = { ...wanted.current, ...part };
    return (queue.current ??= work());
  }, []);
  const change = useCallback((part: Partial<NewsRules>) => {
    setRules((now) => now && { ...now, ...part });
    setFailed(null);
    return ask(part);
  }, [ask]);
  const load = useCallback(() => change({}), [change]);
  useEffect(() => void ask({}), [ask]);

  const loadFailed = <p role="alert" className="text-red-700 dark:text-red-400">Couldn&apos;t load your choices. Reload the page.</p>;
  if (failed && !info) return loadFailed;
  if (!info || !rules) return <Waiting>Loading…</Waiting>;

  const toggleCountry = (code: string, on: boolean) => {
    const now = rules.countries;
    change({ countries: on ? [...now, code] : now.filter((c) => c !== code) });
  };
  const some = rules.others === 'some';
  const counted = { ...rules, countries: rules.countries.filter((c) => info.countries.some((o) => o.code === c)), km: info.homeCity ? rules.km : null };

  return (
    <div className="space-y-6 text-gray-900 dark:text-gray-100">
      <section aria-labelledby="news-title" className="bg-white rounded-lg shadow-md p-6 dark:bg-gray-800">
        <h2 id="news-title" className="text-lg font-semibold">New concerts</h2>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          After each search for new concerts you get one message about all it found for you. If nothing fits, there is no message.
          The Concerts page shows everything either way.
        </p>
        <label className={`${choice} mt-3 -mx-2`}>
          <input type="checkbox" checked={rules.bell} onChange={(e) => change({ bell: e.target.checked })} className={box} />
          <span className="text-sm">
            <span className="block font-semibold">Tell me in the app</span>
            <span className="block text-gray-600 dark:text-gray-400">Under the bell at the top.</span>
          </span>
        </label>
        <TelegramSwitch on={rules.telegram} onSwitch={(telegram) => change({ telegram })} onConnection={load} />
      </section>

      {!brief && (rules.bell || rules.telegram) && (
        <section aria-labelledby="news-what" className="bg-white rounded-lg shadow-md p-6 dark:bg-gray-800">
          <h2 id="news-what" className="text-lg font-semibold">What I hear about</h2>

          <h3 className="mt-4 text-sm font-semibold">Favorite artists</h3>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            Always, in any of your countries.{' '}
            <Link href="/artists?show=favorites" className={link}>
              {info.hasFavorites ? 'See your favorites' : 'You have none yet: choose them'}
            </Link>
          </p>

          <fieldset className="mt-5">
            <legend className="text-sm font-semibold">Other artists you follow</legend>
            <div className="mt-1 -mx-2">
              {OTHERS.map(([value, label, about]) => (
                <label key={value} className={choice}>
                  <input type="radio" name="news-others" checked={rules.others === value} onChange={() => change({ others: value })} className={box} />
                  <span className="text-sm">
                    <span className="block">{label}</span>
                    <span className="block text-gray-600 dark:text-gray-400">{about}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {some && (
            <div className="mt-2 border-l-2 border-gray-200 pl-4 sm:ml-2.5 sm:pl-6 dark:border-gray-700">
              <fieldset>
                <legend className="text-sm font-semibold">In these countries</legend>
                {info.countries.length > 0 ? (
                  <div className="mt-1 -mx-2 grid sm:grid-cols-2 md:grid-cols-3">
                    {info.countries.map((c) => (
                      <label key={c.code} className={choice}>
                        <input type="checkbox" checked={rules.countries.includes(c.code)} onChange={(e) => toggleCountry(c.code, e.target.checked)} className={box} />
                        <span className="text-sm">{c.name}</span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Your countries appear here once you have chosen them.</p>
                )}
              </fieldset>

              <fieldset className="mt-4">
                <legend className="text-sm font-semibold">Close to home</legend>
                {info.homeCity ? (
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <label className={`${choice} -mx-2`}>
                      <input type="checkbox" checked={rules.km !== null} onChange={(e) => change({ km: e.target.checked ? FIRST_KM : null })} className={box} />
                      <span className="text-sm">Not further from {info.homeCity} than</span>
                    </label>
                    <select
                      aria-label={`Distance from ${info.homeCity}`}
                      value={rules.km ?? FIRST_KM}
                      disabled={rules.km === null}
                      onChange={(e) => change({ km: Number(e.target.value) })}
                      className="min-h-[44px] rounded-md border border-gray-300 bg-white px-3 text-base text-gray-900 disabled:bg-gray-100 disabled:text-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:disabled:bg-gray-800 dark:disabled:text-gray-300"
                    >
                      {KM_OPTIONS.map((km) => (
                        <option key={km} value={km}>{kmLabel(km)}</option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                    This needs your home city.{' '}
                    <button type="button" onClick={onHomeCity} className={link}>Set your home city</button>
                  </p>
                )}
              </fieldset>
            </div>
          )}

          <div role="status" className="mt-5 border-t border-gray-200 pt-4 text-sm dark:border-gray-700">
            <p>
              Of the <b>{info.total}</b> {info.total === 1 ? 'concert' : 'concerts'} on your list now, <b>{info.fits}</b> {info.fits === 1 ? 'fits' : 'fit'}.
            </p>
            {onlyFavorites(counted) && (
              <p className="mt-1 text-gray-700 dark:text-gray-300">
                {some ? 'No country and no distance is chosen, so you hear about your favorites only.' : null}
                {!info.hasFavorites && ' You have no favorites yet, so there will be no messages.'}
              </p>
            )}
          </div>
        </section>
      )}
      {failed === 'load' && loadFailed}
      {failed === 'save' && <p role="alert" className="text-red-700 dark:text-red-400">Couldn&apos;t save. Try again.</p>}
    </div>
  );
}
