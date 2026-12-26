import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import { ExternalLink } from 'lucide-react';
import { concertDayKey } from '@/lib/concertDates';
import { idsOf, waitingDuplicates } from '@/lib/duplicates';
import { ingestHealth, KEPT_DAYS } from '@/lib/ingestHealth';
import { jobHealth } from '@/lib/jobHealth';
import { monitoringLinks } from '@/lib/monitoringLinks';
import { planRegroup, storedCities } from '@/lib/regroup';
import Ago from './Ago';
import BackgroundJobs from './BackgroundJobs';
import CityGroups from './CityGroups';
import MergeDuplicates from './MergeDuplicates';
import RetryFailed from './RetryFailed';

const STATUS = {
  PENDING: 'Waiting',
  PROCESSING: 'In progress',
  DONE: 'Written',
  PARTIAL: 'Partly written',
  ERROR: 'Failed',
} as const;
const card = 'bg-white rounded-lg shadow-md p-6 mb-6 text-gray-900 dark:bg-gray-800 dark:text-gray-100';
const heading = 'text-2xl font-semibold mb-4';

export default async function AdminIngestPage() {
  const session = await auth();

  if (!session) {
    redirect('/login?callbackUrl=/admin/ingest');
  }
  if (session.user.role !== 'ADMIN') {
    redirect('/');
  }

  // eslint-disable-next-line react-hooks/purity -- a server component: it renders once for each request
  const now = Math.floor(Date.now() / 1000);
  const [{ workerOn, counts, last, failures, countries }, jobs, duplicates, cities] = await Promise.all([
    ingestHealth(now), jobHealth(now), waitingDuplicates(), storedCities().then(planRegroup),
  ]);
  const failed = counts.PARTIAL + counts.ERROR;
  const watched = monitoringLinks();

  return (
    <div className="min-h-page bg-gray-50 dark:bg-gray-900">
      <div className="page-column py-6 sm:py-8">
        <div className="max-w-4xl">
          <h1 className="mb-2 text-4xl font-bold">Deliveries</h1>
          <p className="mb-6 text-gray-600 dark:text-gray-400">
            Pages of concerts from the scraper agent, the queue that writes them to the database, and the jobs that run after it
          </p>
          {watched.length > 0 && (
            <nav aria-label="Monitoring" className="mb-6 flex flex-wrap gap-2">
              {watched.map(({ name, url }) => (
                <a key={url} href={url} target="_blank" rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-gray-900 hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700">
                  {name}
                  <ExternalLink aria-hidden="true" className="h-4 w-4 text-gray-500 dark:text-gray-400" />
                </a>
              ))}
            </nav>
          )}

          <section aria-labelledby="queue" className={card}>
            <h2 id="queue" className={heading}>Queue</h2>
            {!workerOn && (
              <p className="mb-4 font-medium text-amber-800 dark:text-amber-200">
                This server stores deliveries but doesn&apos;t write them (INGEST_WORKER_ENABLED)
              </p>
            )}
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
              {(Object.keys(STATUS) as (keyof typeof STATUS)[]).map((status) => (
                <div key={status}>
                  <dt className="text-sm text-gray-600 dark:text-gray-400">{STATUS[status]}</dt>
                  <dd className="text-2xl font-semibold tabular-nums">{counts[status]}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">
              {last ? (
                <>
                  Last page: {last.name}, {STATUS[last.status].toLowerCase()} <Ago unix={last.finishedAt} now={now} />
                  {last.concerts !== null && ` (${last.concerts} concerts${last.added !== null ? `, ${last.added} new` : ''})`}.
                </>
              ) : (
                'Nothing written yet.'
              )}{' '}
              Written pages are counted for {KEPT_DAYS} days.
            </p>
          </section>

          <section aria-labelledby="failures" className={card}>
            <h2 id="failures" className={heading}>Not written</h2>
            {failed === 0 ? (
              <p className="text-gray-600 dark:text-gray-400">Nothing waits for a retry.</p>
            ) : (
              <>
                <ul className="mb-4 divide-y divide-gray-200 dark:divide-gray-700">
                  {failures.map((f) => (
                    <li key={f.batchId} className="py-3 first:pt-0">
                      <p className="font-medium">
                        {f.name}{' '}
                        <span className="text-sm font-normal text-gray-600 dark:text-gray-400">
                          {STATUS[f.status].toLowerCase()}{f.finishedAt !== null && <> <Ago unix={f.finishedAt} now={now} /></>}
                        </span>
                      </p>
                      <p className="mt-1 break-words text-sm text-red-700 dark:text-red-400">{f.error}</p>
                    </li>
                  ))}
                </ul>
                {failed > failures.length && <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">And {failed - failures.length} more.</p>}
              </>
            )}
            <RetryFailed count={failed} />
          </section>

          <section aria-labelledby="duplicates" className={card}>
            <h2 id="duplicates" className={heading}>Stored more than once</h2>
            {duplicates.length === 0 ? (
              <p className="text-gray-600 dark:text-gray-400">Nothing waits for a merge.</p>
            ) : (
              <>
                <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
                  Concerts that are one show. The oldest stays and gets the listings, marks and notes of the others. A merge can&apos;t be undone.
                </p>
                <ul className="mb-4 divide-y divide-gray-200 dark:divide-gray-700">
                  {duplicates.map((d) => (
                    <li key={d.keep.id} className="py-3 first:pt-0">
                      <p className="break-words font-medium">
                        {d.content.eventName}{' '}
                        <span className="text-sm font-normal text-gray-600 dark:text-gray-400">
                          {concertDayKey(d.keep.dateStart)}, {d.content.venue || 'no venue'}, {d.keep.cityMapping.originalCity}
                        </span>
                      </p>
                      <ul className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                        {[d.keep, ...d.others].map((c) => (
                          <li key={c.id} className="break-words">
                            <a href={c.eventUrl} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline dark:text-blue-400">{c.eventName}</a>
                            {' '}at {c.venue || 'no venue'} (#{c.id})
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <MergeDuplicates shows={duplicates.map(idsOf)} />
          </section>

          <section aria-labelledby="cities" className={card}>
            <h2 id="cities" className={heading}>Cities</h2>
            <CityGroups plan={cities} />
          </section>

          <section aria-labelledby="jobs" className={card}>
            <h2 id="jobs" className={heading}>Background jobs</h2>
            <BackgroundJobs jobs={jobs} now={now} />
          </section>

          <section aria-labelledby="countries" className={card}>
            <h2 id="countries" className={heading}>Last crawl of each country</h2>
            {countries.length === 0 ? (
              <p className="text-gray-600 dark:text-gray-400">No country is on anybody&apos;s list, and none was delivered.</p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="text-gray-600 dark:text-gray-400">
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">Country</th>
                    <th scope="col" className="py-2 pr-4 font-medium">Last page</th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">Pages</th>
                    <th scope="col" className="py-2 text-right font-medium">Concerts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                  {countries.map((c) => (
                    <tr key={c.code}>
                      <th scope="row" className="py-2 pr-4 font-medium">{c.name}</th>
                      <td className={`py-2 pr-4 ${c.late ? 'font-medium text-amber-800 dark:text-amber-200' : ''}`}>
                        {c.lastAt === null ? `none in ${KEPT_DAYS} days` : <><Ago unix={c.lastAt} now={now} />{c.late && ', late'}</>}
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">{c.pages}</td>
                      <td className="py-2 text-right tabular-nums">{c.concerts}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
