import { MicOff } from 'lucide-react';

/*
 * A marked concert without an artist the user follows (#123, onlyMarked() in
 * lib/concertStatus.ts). Grey: worth knowing, nothing to act on, unlike Delisted.tsx.
 */

/** For a list row. `id`: what the row's button names as its description. */
export function OnlyMarkedBadge({ id }: { id: string }) {
  return (
    <span
      id={id}
      className="inline-flex whitespace-nowrap items-center gap-1 rounded border border-gray-500 dark:border-gray-400 px-1 py-px align-middle text-[11px] font-bold leading-snug text-gray-700 dark:text-gray-300"
    >
      <MicOff aria-hidden="true" strokeWidth={2.5} className="h-3 w-3 flex-none" />
      None of your artists
    </span>
  );
}

/** For the panel and the concert's page. */
export function OnlyMarkedNotice({ className = '' }: { className?: string }) {
  return (
    <div
      role="note"
      className={`flex gap-2.5 rounded-lg border border-gray-400 dark:border-gray-500 px-3 py-2.5 text-sm text-gray-900 dark:text-gray-100 ${className}`}
    >
      <MicOff aria-hidden="true" className="mt-px h-[18px] w-[18px] flex-none text-gray-600 dark:text-gray-400" />
      <div>
        <p className="font-semibold">None of your artists</p>
        <p>No artist you follow is in the line-up. The concert stays on your list because you marked it.</p>
      </div>
    </div>
  );
}
