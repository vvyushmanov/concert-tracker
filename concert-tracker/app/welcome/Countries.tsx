'use client';

/** The setup's countries (#198): a press puts one on the user's list, another takes it off. */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Plus } from 'lucide-react';
import { onTheWay } from '@/lib/onTheWay';
import type { CountryChoice } from '@/lib/setup';

const send = async (method: 'POST' | 'PATCH', body: object) => {
  const r = await fetch('/api/settings/user-countries', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  return { status: r?.status, body: await r?.json().catch(() => null) };
};

/** `coming`: those of them that no crawl has been to yet, by name (lib/newCountries.ts). */
export default function Countries({ choices, coming }: { choices: CountryChoice[]; coming: string[] }) {
  const router = useRouter();
  const [countries, setCountries] = useState(choices);
  const [busy, setBusy] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const put = (country: CountryChoice) => setCountries((old) => (old.some((c) => c.code === country.code) ? old.map((c) => (c.code === country.code ? country : c)) : [...old, country]));
  const failed = () => setMessage({ error: true, text: "Couldn't save. Try again." });

  const add = async (input: string, code: string) => {
    setBusy(code);
    setMessage(null);
    const { status, body } = await send('POST', { input });
    setBusy(null);
    if (status === 400) return setMessage({ error: true, text: `No country is called “${input}”. Try its English name.` });
    if (!body?.success) return failed();
    put({ id: body.country.id, name: body.country.name, code: body.country.code, chosen: true });
    setMessage({ error: false, text: `${body.country.name} is on your list.` });
    router.refresh();
    return true;
  };
  const toggle = async (country: CountryChoice) => {
    if (!country.chosen) return add(country.name, country.code);
    setBusy(country.code);
    setMessage(null);
    const { body } = await send('PATCH', { countryId: country.id, userActive: false });
    setBusy(null);
    if (!body?.success) return failed();
    put({ ...country, chosen: false });
    setMessage({ error: false, text: `${country.name} is off your list.` });
    router.refresh();
  };

  return (
    <section aria-label="Countries" className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
      <ul className="flex flex-wrap gap-2">
        {countries.map((c) => (
          <li key={c.code}>
            <button type="button" aria-pressed={c.chosen} disabled={busy !== null} onClick={() => toggle(c)}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-full border px-4 text-left text-sm font-medium ${c.chosen ? 'border-blue-700 bg-blue-700 text-white hover:bg-blue-800' : 'border-gray-400 bg-white text-gray-900 hover:bg-gray-100 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600'}`}>
              {c.chosen ? <Check aria-hidden="true" className="h-4 w-4 flex-none" /> : <Plus aria-hidden="true" className="h-4 w-4 flex-none" />}
              {c.name}
            </button>
          </li>
        ))}
      </ul>
      <form className="mt-6" onSubmit={async (e) => { e.preventDefault(); if (other.trim() && (await add(other.trim(), ''))) setOther(''); }}>
        <label htmlFor="other-country" className="block text-sm font-semibold">Another country</label>
        <div className="mt-1.5 flex flex-wrap gap-2">
          <input id="other-country" value={other} onChange={(e) => setOther(e.target.value)} maxLength={100} autoComplete="off" placeholder="Norway"
            className="min-h-[44px] min-w-0 flex-1 basis-52 rounded-md border border-gray-400 bg-white px-3 text-base text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-100 dark:placeholder:text-gray-300" />
          <button type="submit" disabled={busy !== null || !other.trim()} className="min-h-[44px] rounded-md bg-blue-700 px-5 text-sm font-semibold text-white hover:bg-blue-800 disabled:bg-gray-200 disabled:text-gray-600 dark:disabled:bg-gray-700 dark:disabled:text-gray-300">Add</button>
        </div>
      </form>
      <p role="status" className={`text-sm ${message ? 'mt-3' : ''} ${message?.error ? 'text-red-700 dark:text-red-400' : 'text-gray-600 dark:text-gray-300'}`}>{message?.text}</p>
      {coming.length > 0 && <p className="mt-3 text-sm">{onTheWay(coming)}</p>}
    </section>
  );
}
