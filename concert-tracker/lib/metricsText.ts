/** Prometheus text exposition (0.0.4) for the ingest queue, the background jobs, the concert search and the outside services. Pure: no database. */
import type { ApiLimits } from '@/lib/apiUsage';
import type { JobStatus } from '@/lib/jobHealth';
import type { inboundStats } from '@/lib/inbound';
import { SECONDS, type RequestStats } from '@/lib/requestStats';

export const INGEST_STATUSES = ['PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'ERROR'] as const;

export interface IngestMetricsInput {
  /** Batches per status; a missing status counts as 0. */
  counts: Partial<Record<string, number>>;
  /** min(createdAt) of PENDING batches, unix seconds. */
  oldestPendingCreatedAt: number | null;
  /** min(startedAt) of PROCESSING batches, unix seconds. */
  oldestProcessingStartedAt: number | null;
  /** max(finishedAt) of DONE batches. */
  lastDoneAt: number | null;
  /** max(finishedAt) over PARTIAL and ERROR batches. */
  lastFailureAt: number | null;
  /** Current time, unix seconds. */
  now: number;
  version: string;
}

/** Label values are fixed enums, a host's name or the package version: escape anyway. */
function esc(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

type Gauge = (name: string, help: string, samples: string[]) => void;
function gauges(write: (gauge: Gauge) => void): string {
  const out: string[] = [];
  write((name, help, samples) => out.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, ...samples));
  return out.join('\n') + '\n';
}

export const renderIngestMetrics = (i: IngestMetricsInput): string => gauges((gauge) => {
  const age = (since: number | null) => (since == null ? 0 : Math.max(0, i.now - since));

  gauge('concert_up', 'The web app is up and answering.', ['concert_up 1']);
  gauge('concert_build_info', 'Build information; the value is always 1.',
    [`concert_build_info{version="${esc(i.version)}"} 1`]);
  gauge('concert_ingest_batches', 'Ingest batches by status.',
    INGEST_STATUSES.map((s) => `concert_ingest_batches{status="${s}"} ${i.counts[s] ?? 0}`));
  gauge('concert_ingest_oldest_pending_age_seconds',
    'Age of the oldest PENDING batch; 0 if none.',
    [`concert_ingest_oldest_pending_age_seconds ${age(i.oldestPendingCreatedAt)}`]);
  gauge('concert_ingest_oldest_processing_age_seconds',
    'Time the oldest PROCESSING batch has been running; 0 if none.',
    [`concert_ingest_oldest_processing_age_seconds ${age(i.oldestProcessingStartedAt)}`]);
  if (i.lastDoneAt != null) {
    gauge('concert_ingest_last_done_timestamp_seconds', 'Unix time the last batch finished as DONE.',
      [`concert_ingest_last_done_timestamp_seconds ${i.lastDoneAt}`]);
  }
  if (i.lastFailureAt != null) {
    gauge('concert_ingest_last_failure_timestamp_seconds', 'Unix time the last batch finished as PARTIAL or ERROR.',
      [`concert_ingest_last_failure_timestamp_seconds ${i.lastFailureAt}`]);
  }
});

const ENDS = ['DONE', 'PARTIAL', 'FAILED', 'INTERRUPTED'] as const;

/**
 * The background jobs (lib/jobHealth.ts). A job that never ran, or never did well, has no sample
 * for that: 0 would be 1970. The runs for one artist or user count only for the time a job is running.
 */
export const renderJobMetrics = (jobs: JobStatus[], now: number): string => gauges((gauge) => {
  const whole = jobs.filter((j) => !j.limited);
  const each = (value: (j: JobStatus) => number | null | undefined, name: string) =>
    whole.flatMap((j) => { const v = value(j); return v == null ? [] : [`${name}{job="${j.job}"} ${v}`]; });
  const add = (name: string, help: string, value: (j: JobStatus) => number | null | undefined) => gauge(name, help, each(value, name));

  add('concert_job_last_success_timestamp_seconds', 'Unix time the last good run of a background job ended.', (j) => j.lastGood?.finishedAt);
  gauge('concert_job_last_outcome', 'How the last run of a background job ended: 1 for that outcome, 0 for the others.',
    whole.flatMap(({ job, last }) => (last ? ENDS.map((o) => `concert_job_last_outcome{job="${job}",outcome="${o}"} ${last.outcome === o ? 1 : 0}`) : [])));
  // Nobody saw when an interrupted run ended
  add('concert_job_last_duration_seconds', 'How long the last run of a background job took; none if it was interrupted.',
    ({ last }) => (last && last.outcome !== 'INTERRUPTED' && last.finishedAt !== null ? Math.max(0, last.finishedAt - last.startedAt) : null));
  add('concert_job_running_age_seconds', 'How long a background job has been running; 0 if it is not.',
    ({ job }) => Math.max(0, ...jobs.map((j) => (j.job === job && j.running ? now - j.running.startedAt : 0))));
  add('concert_job_waiting', 'Artists (metadata) and cities (coords) that are due and not looked up yet.', (j) => j.waiting);
});

/** The concert search (lib/concertSearch/numbersData.ts): its money this month, and what it did in the last seven days. */
export interface SearchMetrics {
  mode: 'off' | 'keep' | 'store';
  /** Dollars this month, and how many it may be. */
  spent: number;
  most: number;
  answered: number;
  failed: number;
  /** Concerts that answers have named, by what our check said of them. */
  concerts: Record<string, number>;
  /** Of the artists' concerts that the crawl had: all, those the answers named, those also seen on a page. */
  known: number;
  knownNamed: number;
  knownSeen: number;
}
const MODES = ['off', 'keep', 'store'] as const;
const VERDICTS = ['confirmed', 'not there', 'unopened', 'held back', 'not checked'] as const;

export const renderSearchMetrics = (s: SearchMetrics): string => gauges((gauge) => {
  gauge('concert_search_mode', 'What the concert search is set to: 1 for that, 0 for the others.', MODES.map((m) => `concert_search_mode{mode="${m}"} ${s.mode === m ? 1 : 0}`));
  gauge('concert_search_month_spent_dollars', 'What the concert search has cost this calendar month (UTC).', [`concert_search_month_spent_dollars ${s.spent}`]);
  gauge('concert_search_month_limit_dollars', 'What the concert search may cost in a calendar month.', [`concert_search_month_limit_dollars ${s.most}`]);
  gauge('concert_search_questions_7d', 'Questions of the last 7 days, by whether an answer came.',
    [`concert_search_questions_7d{outcome="answered"} ${s.answered}`, `concert_search_questions_7d{outcome="failed"} ${s.failed}`]);
  gauge('concert_search_concerts_7d', 'Concerts named in the last 7 days, by what our own check said of them.',
    VERDICTS.map((v) => `concert_search_concerts_7d{verdict="${v}"} ${s.concerts[v] ?? 0}`));
  gauge('concert_search_crawl_concerts_7d', 'Concerts the crawl had of the artists asked about in the last 7 days: all, named by the answer, seen on a page.',
    [`concert_search_crawl_concerts_7d{how="known"} ${s.known}`, `concert_search_crawl_concerts_7d{how="named"} ${s.knownNamed}`, `concert_search_crawl_concerts_7d{how="seen"} ${s.knownSeen}`]);
});

/** A counter by status and a histogram of the time, for each name. */
function requestMetrics(stats: ReadonlyMap<string, RequestStats>, label: string, [counter, counted]: [string, string], [histogram, timed]: [string, string]): string {
  const all = [...stats].sort(([a], [b]) => a.localeCompare(b));
  const requests = all.flatMap(([name, { codes }]) => Object.entries(codes).map(([code, n]) => `${counter}{${label}="${esc(name)}",code="${esc(code)}"} ${n}`));
  const seconds = all.flatMap(([name, { took, seconds: sum }]) => {
    const who = `${label}="${esc(name)}"`;
    let upTo = 0;
    const buckets = took.map((n, i) => `${histogram}_bucket{${who},le="${SECONDS[i] ?? '+Inf'}"} ${(upTo += n)}`);
    return [...buckets, `${histogram}_sum{${who}} ${sum.toFixed(3)}`, `${histogram}_count{${who}} ${upTo}`];
  });
  return [
    `# HELP ${counter} ${counted}`, `# TYPE ${counter} counter`, ...requests,
    `# HELP ${histogram} ${timed}`, `# TYPE ${histogram} histogram`, ...seconds,
  ].join('\n') + '\n';
}

/**
 * What was asked of others since the process started (lib/outbound.ts). A service nobody has asked yet has no
 * sample. The label is "api": "service" is what the monitoring calls the web app itself.
 */
export const renderRequestMetrics = (stats: ReadonlyMap<string, RequestStats>): string => requestMetrics(stats, 'api',
  ['concert_api_requests_total', 'Requests to outside services by HTTP status, or timeout, aborted, error.'],
  ['concert_api_request_duration_seconds', 'Until an outside service began to answer, or the request failed.']);

/** What the server itself answered, and the errors nobody caught (lib/inbound.ts). */
export function renderResponseMetrics({ responses, errors }: ReturnType<typeof inboundStats>): string {
  return requestMetrics(responses, 'kind',
    ['concert_http_responses_total', 'Responses of the web app by kind (page, api, asset) and HTTP status.'],
    ['concert_http_response_duration_seconds', 'Until a response was sent.'],
  ) + [
    '# HELP concert_http_errors_total Errors that a page, an API route or an action did not catch, by route.', '# TYPE concert_http_errors_total counter',
    ...errors.map(({ route, type, count }) => `concert_http_errors_total{route="${esc(route)}",type="${esc(type)}"} ${count}`),
  ].join('\n') + '\n';
}

/** Which outside services are left alone, and how much of the limits is used (lib/apiUsage.ts). */
export const renderLimitMetrics = ({ paused, quotas }: ApiLimits, now: number): string => gauges((gauge) => {
  const of = (q: ApiLimits['quotas'][number]) => `{api="${esc(q.service)}",quota="${esc(q.quota)}"}`;
  gauge('concert_api_paused_seconds', 'How much longer an outside service is not asked, and why: limit, key or failures. None while it is asked.',
    paused.map(({ service, why, until }) => `concert_api_paused_seconds{api="${esc(service)}",why="${why}"} ${Math.max(0, until - now)}`));
  gauge('concert_api_quota_used', 'Requests that count towards a limit, the one of the service (free) or our own.', quotas.map((q) => `concert_api_quota_used${of(q)} ${q.used}`));
  gauge('concert_api_quota_limit', 'That limit.', quotas.map((q) => `concert_api_quota_limit${of(q)} ${q.limit}`));
});
