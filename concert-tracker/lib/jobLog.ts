/**
 * What a background job's lines in the server log have in common: they begin with the job and its id,
 * `[job=ingest id=1346] ...`, so that one job's lines can be found among the others, and carry no credentials.
 */
import { randomBytes } from 'crypto';

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

const REDACTIONS: [RegExp, string][] = [
  [/(\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s:@]+:[^@\s/]+@/g, '$1***@'],
  [/(?<![/\w])[\w.%-]+:[^@\s/:]+@(?=[\w.-]+:\d+)/g, '***@'],
  [/\b(api_?key|apikey|access_?token|token|password|passwd|secret|client_secret|auth)=([^&\s'"]+)/gi, '$1=***'],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***'],
];

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '');
}

/** Mask URL userinfo, key=value secrets and bearer/basic credentials. */
export function redact(s: string): string {
  let out = s;
  for (const [re, repl] of REDACTIONS) out = out.replace(re, repl);
  return out;
}

/** `[job=<name> id=<id>]` */
export function jobTag(job: string, id?: string | number): string {
  return `[job=${job} id=${id ?? newJobId()}]`;
}

/** A short id for a job run that has no natural one. */
export function newJobId(): string {
  return randomBytes(3).toString('hex');
}
