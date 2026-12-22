/**
 * Forward a spawned Python job's output to the server log, one line at a time.
 *
 * The Python scripts log `LEVEL [module]: message` to stderr (utils/logging_config.py)
 * and keep stdout for their result. Every forwarded line:
 *   - carries the job and its id: `[job=ingest id=1346] ...`, so one job's lines
 *     can be found among the others;
 *   - is written at its own level: ERROR/CRITICAL and tracebacks via console.error,
 *     WARNING via console.warn, the rest via console.log — so an error in a job is
 *     an error in the pod log, not an info line;
 *   - has ANSI colour codes removed and credentials masked (a second net behind
 *     the scripts' own redaction).
 *
 * Pure parts (stripAnsi, redact, lineLevel, createLineForwarder) are unit-tested.
 */
import type { ChildProcess } from 'child_process';
import { randomBytes } from 'crypto';

export type LineLevel = 'error' | 'warn' | 'info' | 'debug';

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const LEVEL_PREFIX = /^(DEBUG|INFO|WARNING|ERROR|CRITICAL)\b/;

const REDACTIONS: [RegExp, string][] = [
  [/(\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s:@]+:[^@\s/]+@/g, '$1***@'],
  [/(?<![/\w])[\w.%-]+:[^@\s/:]+@(?=[\w.-]+:\d+)/g, '***@'],
  [/\b(api_?key|apikey|access_?token|token|password|passwd|secret|client_secret|auth)=([^&\s'"]+)/gi, '$1=***'],
  [/(\/download\/)[^/\s?#]+/g, '$1***'], // Webshare proxy-list token (path segment)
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

/**
 * The level of one (ANSI-free) output line. A line with no level prefix
 * continues the previous line (a traceback, a multi-line message) and keeps its
 * level; a Python traceback header is an error.
 */
export function lineLevel(line: string, previous: LineLevel): LineLevel {
  const m = LEVEL_PREFIX.exec(line);
  if (m) {
    switch (m[1]) {
      case 'ERROR':
      case 'CRITICAL':
        return 'error';
      case 'WARNING':
        return 'warn';
      case 'DEBUG':
        return 'debug';
      default:
        return 'info';
    }
  }
  if (line.startsWith('Traceback (most recent call last)')) return 'error';
  return previous;
}

export interface LogSink {
  error: (line: string) => void;
  warn: (line: string) => void;
  log: (line: string) => void;
}

export interface ForwardOptions {
  /** Lines not to forward (e.g. the INGEST_RESULT line, parsed elsewhere). */
  skip?: (line: string) => boolean;
  /** Where to write; default console. */
  sink?: LogSink;
}

/** A splitter for one stream: push() chunks, end() flushes a last partial line. */
export function createLineForwarder(tag: string, opts: ForwardOptions = {}) {
  const sink = opts.sink ?? console;
  let buf = '';
  let level: LineLevel = 'info';
  const emit = (raw: string) => {
    const line = stripAnsi(raw).replace(/\r$/, '');
    if (!line.trim() || opts.skip?.(line)) return;
    level = lineLevel(line, level);
    const out = `${tag} ${redact(line)}`;
    if (level === 'error') sink.error(out);
    else if (level === 'warn') sink.warn(out);
    else sink.log(out);
  };
  return {
    push(chunk: string) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        emit(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    },
    end() {
      if (buf) emit(buf);
      buf = '';
    },
  };
}

/** `[job=<name> id=<id>]` */
export function jobTag(job: string, id?: string | number): string {
  return `[job=${job} id=${id ?? newJobId()}]`;
}

/** A short id for a job run that has no natural one. */
export function newJobId(): string {
  return randomBytes(3).toString('hex');
}

/**
 * Forward both streams of a spawned job. Its environment should come from the
 * server's own (spawn's default), so LOG_LEVEL on the Deployment reaches it.
 */
export function forwardJob(proc: ChildProcess, tag: string, opts: ForwardOptions = {}): void {
  for (const stream of [proc.stdout, proc.stderr]) {
    if (!stream) continue;
    const f = createLineForwarder(tag, opts);
    stream.on('data', (d: Buffer) => f.push(d.toString()));
    stream.on('end', () => f.end());
  }
}

/** Exit codes the scripts share (see scripts/fetch_metadata.py). */
export const EXIT_PARTIAL = 2;
export const EXIT_BUSY = 3;
/** sync_user_artists.py: Last.fm not configured for the user, or it refused the username/key. */
export const EXIT_NOT_CONFIGURED = 4;

/**
 * Did the job do its work? If not, it is worth another try later: a write or a
 * provider failed, another run held the lock, or it was killed (code null).
 */
export function endedWell(code: number | null, okCodes: Record<number, string> = {}): boolean {
  return code === 0 || (code !== null && code in okCodes);
}

/** One line for a finished job, at the level its exit code deserves. */
export function logJobExit(
  tag: string,
  code: number | null,
  sink: LogSink = console,
  okCodes: Record<number, string> = {},
): void {
  if (code !== null && okCodes[code]) sink.log(`${tag} finished: ${okCodes[code]}`);
  else if (code === 0) sink.log(`${tag} finished`);
  else if (code === EXIT_BUSY) sink.log(`${tag} skipped: another run holds the lock`);
  else if (code === EXIT_PARTIAL) sink.warn(`${tag} finished with failures (exit ${code})`);
  else sink.error(`${tag} failed (exit ${code})`);
}
