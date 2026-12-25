/** Instead of an empty list or calendar: what it takes to fill it. */
import { onTheWay } from '@/lib/onTheWay';
import SetupAgain from './SetupAgain';

/** `coming`: countries on their list that no crawl has been to yet (lib/newCountries.ts). */
export default function NothingYet({ followed, coming }: { followed: number; coming: string[] }) {
  const waits = followed > 0 && coming.length > 0;
  return (
    <div className="rounded-lg bg-white px-4 py-16 text-center shadow dark:bg-gray-800">
      <h2 className="mb-4 text-2xl font-semibold">{waits ? 'Your concerts are on their way' : 'No matching concerts yet'}</h2>
      {!waits && <p className="mb-6 text-gray-600 dark:text-gray-400">Follow some artists{coming.length === 0 && ' and pick your countries'} to see relevant concerts.</p>}
      {coming.length > 0 && <p className="mx-auto mb-6 max-w-xl text-gray-600 dark:text-gray-400">{onTheWay(coming)}</p>}
      <SetupAgain step="artists" className="min-h-[44px] rounded-md bg-blue-700 px-6 py-3 text-white hover:bg-blue-800">{waits ? 'Choose more artists' : 'Choose artists'}</SetupAgain>
    </div>
  );
}
