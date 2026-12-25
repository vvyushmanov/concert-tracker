'use client';

/** Artists to follow with one press: who plays most in the user's countries (#198), and whom a friend wants to see (#359). */
import { useId, useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { Check, Plus } from 'lucide-react';
import type { ArtistChoice } from '@/lib/setup';

export default function PlayingSoon({ artists, title, about }: { artists: ArtistChoice[]; title: string; about: string }) {
  const heading = useId();
  const router = useRouter();
  const [busy, setBusy] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  if (artists.length === 0) return null;

  const toggle = async ({ id, following }: ArtistChoice) => {
    setBusy(id);
    setFailed(false);
    const r = await (following
      ? fetch(`/api/user-artists?artistId=${id}`, { method: 'DELETE' })
      : fetch('/api/user-artists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ artistId: id }) })
    ).catch(() => null);
    setBusy(null);
    setFailed(!r?.ok);
    router.refresh(); // it says who is followed now
  };

  return (
    <section aria-labelledby={heading} className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
      <h2 id={heading} className="break-words text-lg font-semibold">{title}</h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">{about}</p>
      <ul className="mt-4 grid gap-2 sm:grid-cols-2">
        {artists.map((a) => (
          <li key={a.id}>
            <button type="button" aria-pressed={a.following} disabled={busy === a.id} onClick={() => toggle(a)}
              className={`flex min-h-[56px] w-full items-center gap-3 rounded-lg border p-2 pr-3 text-left ${a.following ? 'border-blue-700 bg-blue-50 dark:border-blue-400 dark:bg-blue-950' : 'border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700'}`}>
              {a.imageUrl ? <Image src={a.imageUrl} alt="" width={40} height={40} className="h-10 w-10 flex-none rounded-full object-cover" /> : <span aria-hidden="true" className="h-10 w-10 flex-none rounded-full bg-gray-200 dark:bg-gray-600" />}
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-medium">{a.name}</span>
                <span className="block text-sm text-gray-600 dark:text-gray-300">{a.concerts} {a.concerts === 1 ? 'concert' : 'concerts'}</span>
              </span>
              {a.following ? <Check aria-hidden="true" className="h-5 w-5 flex-none text-blue-700 dark:text-blue-300" /> : <Plus aria-hidden="true" className="h-5 w-5 flex-none text-gray-600 dark:text-gray-300" />}
            </button>
          </li>
        ))}
      </ul>
      {failed && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">Couldn&apos;t save. Try again.</p>}
    </section>
  );
}
