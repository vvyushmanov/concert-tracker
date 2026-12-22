'use client';

import { useConcertUrl } from './useConcertUrl';

const VIEWS = [
  { key: 'timeline', label: 'Timeline' },
  { key: 'tours', label: 'Tours' },
] as const;

/** Timeline | Tours (#44): the same concerts by date, or each tour once. */
export default function ViewSwitch() {
  const { filters, setFilters } = useConcertUrl();
  return (
    <div role="group" aria-label="View" className="flex flex-none rounded-xl bg-gray-200 dark:bg-gray-800 p-[3px]">
      {VIEWS.map(({ key, label }) => (
        <button
          key={key}
          type="button"
          aria-pressed={filters.view === key}
          onClick={() => {
            setFilters({ view: key });
            window.scrollTo({ top: 0 });
          }}
          className={`min-h-[38px] max-md:min-h-11 px-3.5 md:px-4 rounded-[9px] text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
            filters.view === key
              ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-600 dark:text-white'
              : 'text-gray-700 hover:text-gray-950 dark:text-gray-300 dark:hover:text-white'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
