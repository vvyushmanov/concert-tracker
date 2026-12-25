import type { ReactNode } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { concertDayKey, DAY_SECONDS as DAY } from '@/lib/concertDates';
import { bySite, byVersion, numbersOf, type Numbers } from '@/lib/concertSearch/numbers';
import { answersBetween, judgedLately, lastAnswers, searchState, toLookAt, type ClaimSeen } from '@/lib/concertSearch/numbersData';
import { leftOutNow } from '@/lib/concertSearch/job';
import { CLOSED_SITES } from '@/lib/pageCheck/sites';
import Ago from '../ingest/Ago';
import { LastRun } from '../ingest/BackgroundJobs';
import Judge from './Judge';
import SearchNow from './SearchNow';

const card = 'bg-white rounded-lg shadow-md p-6 mb-6 text-gray-900 dark:bg-gray-800 dark:text-gray-100';
const heading = 'text-2xl font-semibold mb-4';
const quiet = 'text-sm text-gray-600 dark:text-gray-400';
const link = 'text-blue-700 underline dark:text-blue-400';
const MODE = { off: 'Off', keep: 'Only counting', store: 'Storing' } as const;
const WHY: Record<string, string> = { followed: 'just followed', country: 'a new country', lost: 'a concert vanished', round: 'its turn' };
const FATE: Record<string, string> = { new: 'new to the app', joined: 'known already', again: 'known already', rejected: 'not taken' };
const VERDICT: Record<string, string> = { confirmed: 'Seen on a page', 'not there': 'Not on its pages', unopened: 'No page opened', 'held back': 'Held back' };
/** What a question cost in the trials of December 2026. */
const USUAL_PRICE = 0.025;

const dollars = (n: number) => `$${n.toFixed(2)}`;
const share = (n: number, of: number) => (of === 0 ? '–' : `${n} (${Math.round((n / of) * 100)}%)`);
const each = (price: number, n: number) => (n === 0 ? '–' : `$${(price / n).toFixed(3)}`);

type Line = [what: string, of: (n: Numbers) => string | number];
const LINES: Line[] = [
  ['Questions', (n) => n.asked],
  ['Asked at once', (n) => share(n.atOnce, n.asked)],
  ['Answered', (n) => share(n.answered, n.asked)],
  ['Cost', (n) => dollars(n.spent)],
  ['Concerts named', (n) => n.named],
  ['Worth a look', (n) => share(n.worthALook, n.named)],
  ['A page opened', (n) => share(n.opened, n.worthALook)],
  ['Seen on a page', (n) => share(n.confirmed, n.worthALook)],
  ['New to the app', (n) => n.added],
  ['Known already', (n) => n.joined + n.again],
  ['Cost of a new one', (n) => each(n.spent, n.added)],
  ['Named, of those the crawl knew', (n) => share(n.knownNamed, n.known)],
  ['Seen, of those the crawl knew', (n) => share(n.knownConfirmed, n.known)],
  ['In the next answer again', (n) => share(n.steady.again, n.steady.had)],
  ['Wrong, of those looked at', (n) => share(n.judged.wrong, n.judged.wrong + n.judged.right)],
];

/** A wide table scrolls by itself on a phone, also with the keyboard. A group: the region is the section around it. */
function Table({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} tabIndex={0} className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-gray-600 dark:text-gray-400">
          <tr>{head.map((h, i) => <th key={h || i} scope="col" className={`py-2 pr-4 font-medium last:pr-0 ${i > 0 ? 'whitespace-nowrap text-right' : ''}`}>{h || <span className="sr-only">What</span>}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-gray-200 dark:divide-gray-700">{children}</tbody>
      </table>
    </div>
  );
}
const Cells = ({ all }: { all: (string | number)[] }) => all.map((value, i) => <td key={i} className="whitespace-nowrap py-2 pr-4 text-right tabular-nums last:pr-0">{value}</td>);

function Concert({ claim: c }: { claim: ClaimSeen }) {
  return (
    <>
      <p className="break-words font-medium">
        {c.artist}{' '}
        <span className="text-sm font-normal text-gray-600 dark:text-gray-400">
          {[c.day === null ? 'no day' : concertDayKey(c.day), c.event, c.venue, c.city, c.country].filter(Boolean).join(', ')}
        </span>
      </p>
      <ul className={`mt-1 ${quiet}`}>
        {(c.pages.length > 0 ? c.pages : c.urls.map((url) => ({ url, site: null, has: false, opened: true, days: true, why: undefined }))).map((p) => (
          <li key={p.url} className="break-all">
            <a href={p.url} target="_blank" rel="noopener noreferrer nofollow" className={link}>{p.url}</a>
            {p.site !== null && ` ${p.has ? 'has it' : !p.opened ? `didn't open: ${p.why}` : p.days ? "doesn't have it" : 'shows no days'}`}
          </li>
        ))}
      </ul>
    </>
  );
}

function ToJudge({ claims }: { claims: ClaimSeen[] }) {
  return (
    <ul className="divide-y divide-gray-200 dark:divide-gray-700">
      {claims.map((c) => (
        <li key={c.id} className="py-3 first:pt-0 last:pb-0">
          <Concert claim={c} />
          {c.concertId !== null && <p className={`mt-1 ${quiet}`}><Link href={`/concerts/${c.concertId}`} className={link}>As the app shows it</Link></p>}
          <Judge id={c.id} name={`${c.artist}, ${c.day === null ? 'no day' : concertDayKey(c.day)}`} was={c.judged as 'right' | 'wrong' | null} reason={c.judgedWhy} />
        </li>
      ))}
    </ul>
  );
}

type State = Awaited<ReturnType<typeof searchState>>;
const Run = ({ what, run, now }: { what: string; run: State['last']; now: number }) => (
  <>
    <p>{what}: {run ? <LastRun run={run} now={now} /> : 'none yet'}</p>
    {run?.summary && <p className="break-words">{run.summary}</p>}
    {run?.error && <p className="break-words text-red-700 dark:text-red-400">{run.error}</p>}
  </>
);

export default async function AdminSearchPage() {
  const session = await auth();
  if (!session) redirect('/login?callbackUrl=/admin/search');
  if (session.user.role !== 'ADMIN') redirect('/');

  // eslint-disable-next-line react-hooks/purity -- a server component: it renders once for each request
  const now = Math.floor(Date.now() / 1000);
  const [state, answers, claims, judged, last, leftOut] = await Promise.all([searchState(now), answersBetween(now - 60 * DAY, now + 1), toLookAt(now, 10), judgedLately(now, 10), lastAnswers(15), leftOutNow(now)]);
  const between = (from: number, to: number) => answers.filter((a) => a.askedAt >= now - from * DAY && a.askedAt < now - to * DAY + (to === 0 ? 1 : 0));
  const month = between(30, 0);
  const columns = [between(7, 0), between(14, 7), month, between(60, 30)].map(numbersOf);
  const numbers = columns[2];
  const versions = byVersion(answers);
  const sites = bySite(month).filter((s) => s.pages > s.readable).sort((a, b) => (b.pages - b.readable) - (a.pages - a.readable)).slice(0, 15);
  const isOn = state.mode !== 'off' && state.hasKey;
  const unreadable = leftOut.filter((site) => !CLOSED_SITES.includes(site));

  return (
    <div className="min-h-page bg-gray-50 dark:bg-gray-900">
      <div className="page-column py-6 sm:py-8">
        <div className="max-w-4xl">
          <h1 className="mb-2 text-4xl font-bold">Concert search</h1>
          <p className="mb-6 text-gray-600 dark:text-gray-400">
            Each artist somebody follows is searched for on the web about once a week. A concert counts only when our own check has seen it on a page.
          </p>

          <section aria-labelledby="now" className={card}>
            <h2 id="now" className={heading}>Now</h2>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {[
                ['Search', isOn ? MODE[state.mode] : 'Off'],
                ['Spent this month', `${dollars(state.month.spent)} of ${dollars(state.month.most)}`],
                ['Artists waiting', `${state.due} of ${state.artists}`],
                ['Questions a day', `${state.perDay} at most`],
              ].map(([what, value]) => (
                <div key={what}>
                  <dt className={quiet}>{what}</dt>
                  <dd className="text-xl font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            <div className={`mt-4 space-y-1 ${quiet}`}>
              <Run what="Last search" run={state.last} now={now} />
              {state.lastAtOnce && <Run what="Last one for somebody who waited" run={state.lastAtOnce} now={now} />}
              {isOn && state.mode === 'store' && !state.storesHere && <p className="font-medium text-amber-800 dark:text-amber-200">This server stores nothing it finds, it only counts (INGEST_WORKER_ENABLED).</p>}
              <p>
                {isOn ? 'The limits, and whether it stores what it finds, are in the ' : 'It needs a key and to be turned on, both in the '}
                <Link href="/admin/settings" className={link}>global settings</Link>.
              </p>
            </div>
            {isOn && <SearchNow isRunning={state.isRunning} price={numbers.asked > numbers.guessed ? numbers.spent / numbers.asked : USUAL_PRICE} />}
          </section>

          <section aria-labelledby="found" className={card}>
            <h2 id="found" className={heading}>What it found</h2>
            {numbers.dry && <p className={`mb-4 ${quiet}`}>New and known are what storing would have done: the search only counts, or did for a part of the time.</p>}
            <Table label="What it found" head={['', '7 days', 'The 7 before', '30 days', 'The 30 before']}>
              {LINES.map(([what, of]) => (
                <tr key={what}>
                  <th scope="row" className="min-w-36 py-2 pr-4 font-medium">{what}</th>
                  <Cells all={columns.map(of)} />
                </tr>
              ))}
            </Table>
            {numbers.failed.length > 0 && <p className={`mt-4 ${quiet}`}>Questions without an answer in 30 days: {numbers.failed.map(([why, n]) => `${why} ${n}`).join(', ')}.</p>}
          </section>

          <section aria-labelledby="look" className={card}>
            <h2 id="look" className={heading}>To look at</h2>
            <p className={`mb-4 ${quiet}`}>
              New concerts that only the search knows, those with a single page first. Open the page: is the concert there, with this artist, on this day?
              A wrong one no longer counts, and no later search for this artist brings it back. If another artist&apos;s page has it, too, that one comes next.
            </p>
            {claims.length === 0 ? <p className="text-gray-600 dark:text-gray-400">Nothing to look at.</p> : <ToJudge claims={claims} />}
            {judged.length > 0 && (
              <details className="mt-4">
                <summary className="cursor-pointer font-medium">Looked at in the last two weeks ({judged.length === 10 ? 'the last 10' : judged.length})</summary>
                <div className="mt-3"><ToJudge claims={judged} /></div>
              </details>
            )}
          </section>

          <section aria-labelledby="lost" className={card}>
            <h2 id="lost" className={heading}>Where concerts were lost</h2>
            {numbers.lost.length === 0 ? <p className="text-gray-600 dark:text-gray-400">None in 30 days.</p> : (
              <Table label="Where concerts were lost in 30 days" head={['Why', 'Concerts']}>
                {numbers.lost.map(({ at, why, count }) => (
                  <tr key={`${at} ${why}`}>
                    <th scope="row" className="break-words py-2 pr-4 font-normal"><span className="font-medium">{VERDICT[at] ?? at}</span>: {why || 'nobody knows'}</th>
                    <Cells all={[count]} />
                  </tr>
                ))}
              </Table>
            )}
          </section>

          <section aria-labelledby="versions" className={card}>
            <h2 id="versions" className={heading}>Versions of the question</h2>
            <p className={`mb-4 ${quiet}`}>In the last 60 days. Each has asked about other artists on other days, so a small difference says nothing.</p>
            {versions.length === 0 ? <p className="text-gray-600 dark:text-gray-400">Nobody was asked yet.</p> : (
              <Table label="Versions of the question" head={['Version', 'Questions', 'Each', 'Seen on a page', 'Seen, of the crawl’s']}>
                {versions.map((v) => (
                  <tr key={`${v.question} ${v.check} ${v.model}`}>
                    <th scope="row" className="min-w-36 py-2 pr-4 font-medium">
                      {v.question}, check {v.check} <span className="block text-sm font-normal text-gray-600 dark:text-gray-400">{v.model}, since {concertDayKey(v.since)}</span>
                    </th>
                    <Cells all={[v.asked, each(v.spent, v.asked), share(v.confirmed, v.worthALook), share(v.knownConfirmed, v.known)]} />
                  </tr>
                ))}
              </Table>
            )}
          </section>

          <section aria-labelledby="sites" className={card}>
            <h2 id="sites" className={heading}>Sites that can&apos;t be read</h2>
            {sites.length > 0 && (
              <Table label="Sites that can't be read" head={['Site', 'Pages named', 'Readable', 'Mostly']}>
                {sites.map((s) => (
                  <tr key={s.site}>
                    <th scope="row" className="min-w-40 break-words py-2 pr-4 font-medium">{s.site}</th>
                    <Cells all={[s.pages, share(s.readable, s.pages), s.why[0]?.[0] ?? '–']} />
                  </tr>
                ))}
              </Table>
            )}
            <p className={`${sites.length > 0 ? 'mt-4 ' : ''}break-words ${quiet}`}>
              {unreadable.length > 0 ? `The next questions leave out, for some weeks: ${unreadable.join(', ')}.` : 'The next questions leave no site out for that.'}
            </p>
          </section>

          <section aria-labelledby="answers" className={card}>
            <h2 id="answers" className={heading}>Last questions</h2>
            {last.length === 0 ? <p className="text-gray-600 dark:text-gray-400">None yet.</p> : (
              <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                {last.map((a) => {
                  const seen = a.claims.filter((c) => c.verdict === 'confirmed').length;
                  const about = <>{' '}<Ago unix={a.askedAt} now={now} />, {WHY[a.why] ?? a.why}{a.atOnce && ', asked at once'}, {dollars(a.price)}</>;
                  return (
                    <li key={a.id} className="py-3 first:pt-0 last:pb-0">
                      {a.claims.length === 0 ? (
                        <p className="break-words"><span className="font-medium">{a.name}</span> <span className={quiet}>{about}: {a.state === 'FAILED' ? `${a.failure}. ${a.detail ?? ''}` : a.state === 'ASKED' ? 'being asked' : 'no concerts'}</span></p>
                      ) : (
                        <details>
                          <summary className="cursor-pointer break-words"><span className="font-medium">{a.name}</span> <span className={quiet}>{about}: {a.claims.length} named, {seen} seen on a page</span></summary>
                          <ul className="mt-3 space-y-3 border-l-2 border-gray-200 pl-4 dark:border-gray-700">
                            {a.claims.map((c) => (
                              <li key={c.id}>
                                <Concert claim={c} />
                                <p className={quiet}>{c.verdict === null ? 'Not checked yet' : `${VERDICT[c.verdict] ?? c.verdict}${c.why ? `: ${c.why}` : ''}${c.fate ? `, ${FATE[c.fate] ?? c.fate}` : ''}`}</p>
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
