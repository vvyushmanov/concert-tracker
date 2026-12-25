'use client';

/**
 * Whose concerts are being looked for (#350). Meanwhile it asks every few seconds how far that is, and has the page loaded
 * anew when somebody is through: their concerts are then simply there. Nothing to say, nothing on the page.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Clock, Loader2 } from 'lucide-react';
import type { Looking } from '@/lib/concertSearch/soon';
import { lookingText, onlyOf } from '@/lib/lookingText';

const key = (search: Looking | null) => JSON.stringify([search?.looking, search?.later].map((all) => all?.map((a) => a.id)));

/** `artistId`: only of this artist. */
export default function LookingForConcerts({ search, artistId, className = '' }: { search: Looking | null; artistId?: number; className?: string }) {
  const router = useRouter();
  const said = onlyOf(search, artistId);
  const count = said?.looking.length ?? 0;
  const onPage = key(said);

  useEffect(() => {
    if (count === 0) return;
    let isGone = false;
    const everyMs = count > 3 ? 10_000 : 4000; // a whole list takes some minutes, and each time the page is loaded anew
    const look = async () => {
      if (document.hidden) return;
      const answer: { search: Looking | null } | null = await fetch('/api/user-artists/looking', { signal: AbortSignal.timeout(everyMs) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (answer && !isGone && key(onlyOf(answer.search, artistId)) !== onPage) router.refresh();
    };
    const timer = setInterval(look, everyMs);
    return () => { isGone = true; clearInterval(timer); };
  }, [count, onPage, artistId, router]);

  if (!said) return null;
  const Icon = count > 0 ? Loader2 : Clock;
  return (
    <p role="status" className={`flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300 ${className}`}>
      <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 flex-none ${count > 0 ? 'animate-spin motion-reduce:animate-none' : ''}`} />
      <span className="min-w-0 break-words">{lookingText(said)}</span>
    </p>
  );
}
