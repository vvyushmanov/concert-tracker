'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ImageIcon } from 'lucide-react';
import { Busy } from '@/app/components/Waiting';
import type { NewImage } from '@/lib/metadataJobs';

const SAID: Record<NewImage['outcome'], string> = {
  new: 'Here is a new image.',
  same: 'There is no other image.',
  none: 'Nobody has an image.',
  unanswered: 'Not everybody has answered. The next metadata refresh asks again.',
  searching: 'Still looking. Reload the page in a minute.',
};

/** For admins: ask the sources of images about this artist again, also those that aren't due (#206). */
export default function NewImageButton({ artistId, hasImage }: { artistId: number; hasImage: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  async function look() {
    setBusy(true);
    setSaid(null);
    try {
      const r = await fetch(`/api/admin/artists/${artistId}/image`, { method: 'POST' });
      if (!r.ok) throw new Error(`${r.status}`);
      const { outcome, problem }: NewImage = await r.json();
      setSaid([SAID[outcome], problem].filter(Boolean).join(' '));
      router.refresh();
    } catch {
      setSaid("That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={look}
        disabled={busy}
        className="inline-flex items-center gap-2 text-blue-600 hover:underline disabled:cursor-wait disabled:text-gray-600 disabled:no-underline dark:text-blue-400 dark:disabled:text-gray-400"
      >
        <ImageIcon aria-hidden="true" className="h-4 w-4 flex-none" />
        {busy ? <Busy>Looking for an image…</Busy> : hasImage ? 'Look for another image' : 'Look for an image'}
      </button>
      <p role="status" className="min-w-0 basis-full break-words text-sm text-gray-600 empty:hidden dark:text-gray-400">{said}</p>
    </>
  );
}
