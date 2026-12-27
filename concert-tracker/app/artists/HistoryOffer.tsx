import Link from 'next/link';

/** For who has connected Spotify and loaded no history file (#395): most don't know that there is one. How to get it is said there. */
export default function HistoryOffer() {
  return (
    <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">
      Spotify tells the app your last 50 plays only.{' '}
      <Link href="/settings?tab=spotify#history" className="font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">Load your whole history</Link> to
      count the plays from before, too.
    </p>
  );
}
