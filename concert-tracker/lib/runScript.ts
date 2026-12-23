/**
 * The one way the web app starts a Python script (#65). Every script has a deadline: at its end it
 * gets SIGTERM, and SIGKILL if it is still there 10 s later. So a script that hangs costs its
 * caller that long and no longer. runScript() never rejects: how a run ended is in its result.
 * One that runs in the background goes through runJob() (lib/jobRuns.ts), which also stores that.
 *
 * Server only.
 */
import { spawn, type ChildProcess } from 'child_process';
import { createLineForwarder } from '@/lib/jobLog';

// The image's paths; the tests run the scripts of their checkout, or their own
const SCRIPTS_DIR = process.env.SCRIPTS_DIR ?? '/app/scripts';
const PYTHON = process.env.PYTHON_BIN ?? 'python3';

const MIN = 60;
/** How long a script may run, in seconds. A new script needs its line here. The tests set shorter ones. */
export const DEADLINE_S = {
  'ingest_json.py': 2 * MIN, // a page takes 1 s, at most 3 s
  'fetch_metadata.py': 180 * MIN, // 733 artists took 36 min
  'backfill_city_coords.py': 15 * MIN, // up to 4 min
  'data_sanity_report.py': 5 * MIN, // 1 s
  'sync_user_artists.py': 10 * MIN, // 10,000 artists take about 2 min. A Last.fm that is down ends it after 93 s
  'search_place.py': 30, // someone waits: Python's start, the shared request clock and one request
};
export type Script = keyof typeof DEADLINE_S;

/** From SIGTERM to SIGKILL; and how long the output of a script that has ended may stay open. */
export const GRACE = { seconds: 10 };

export interface ScriptRun {
  /** null: it was stopped or killed, or it never started. */
  code: number | null;
  /** It ran into its deadline. */
  timedOut: boolean;
  /** For a message: "exit 1", "stopped after 2 min", "killed by SIGKILL", "could not start: …". */
  ended: string;
  /** Its lines that begin with one of `answers`, as it wrote them. */
  answer: string;
  /** The last it said on stderr. */
  stderrTail: string;
}

export interface ScriptOptions {
  /** What its lines carry in the server log (jobTag). */
  tag: string;
  /** Beginnings of the lines that are its answer (`INGEST_RESULT `): returned, not logged. */
  answers?: string[];
  /** Lines that begin with `prefix` are handed over as they come, without it, and not logged. */
  hear?: { prefix: string; line: (rest: string) => void };
  /** Shorter than the script's own deadline, for a run that does less. */
  deadlineS?: number;
}

const span = (s: number) => (s >= MIN ? `${Math.round(s / MIN)} min` : `${s} s`);

/** Run a script to its end, its output forwarded to the server log at its own level (lib/jobLog.ts). */
export function runScript(script: Script, args: string[], opts: ScriptOptions): Promise<ScriptRun> {
  const { tag, answers = [], hear, deadlineS = DEADLINE_S[script] } = opts;
  return new Promise((resolve) => {
    const answer: string[] = [];
    let stderrTail = '';
    let timedOut = false;
    let deadline: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;

    const end = (code: number | null, ended: string) => {
      clearTimeout(deadline);
      clearTimeout(grace);
      resolve({ code, timedOut, ended, answer: answer.join('\n'), stderrTail });
    };

    let proc: ChildProcess;
    try {
      proc = spawn(PYTHON, ['-u', `${SCRIPTS_DIR}/${script}`, ...args], { cwd: SCRIPTS_DIR });
    } catch (e) {
      return end(null, `could not start: ${e instanceof Error ? e.message : e}`);
    }
    proc.on('error', (e) => {
      if (proc.pid === undefined) end(null, `could not start: ${e.message}`);
      else console.error(`${tag} ${e.message}`); // it could not be signalled
    });

    const out = createLineForwarder(tag, {
      skip: (line) => {
        if (hear && line.startsWith(hear.prefix)) {
          try {
            hear.line(line.slice(hear.prefix.length));
          } catch (e) {
            console.error(`${tag} ${e}`); // thrown here it would end the whole server
          }
          return true;
        }
        if (!answers.some((a) => line.startsWith(a))) return false;
        answer.push(line);
        return true;
      },
    });
    const err = createLineForwarder(tag);
    // Without a file descriptor to spare it has no streams, only the error above
    proc.stdout?.setEncoding('utf8').on('data', (s: string) => out.push(s));
    proc.stderr?.setEncoding('utf8').on('data', (s: string) => {
      stderrTail = (stderrTail + s).slice(-2000);
      err.push(s);
    });

    deadline = setTimeout(() => {
      timedOut = true;
      console.error(`${tag} still running after ${span(deadlineS)}: stopping it`);
      proc.kill('SIGTERM');
      grace = setTimeout(() => {
        console.error(`${tag} did not stop: killing it`);
        proc.kill('SIGKILL');
      }, GRACE.seconds * 1000);
    }, deadlineS * 1000);

    proc.on('exit', () => {
      clearTimeout(deadline);
      clearTimeout(grace);
      // A process it left behind may hold its output open, and `close` waits for that
      grace = setTimeout(() => {
        proc.stdout?.destroy();
        proc.stderr?.destroy();
      }, GRACE.seconds * 1000);
    });
    proc.on('close', (code, signal) => {
      out.end();
      err.end();
      if (code === 0) timedOut = false; // it finished just as its time was up
      end(code, timedOut ? `stopped after ${span(deadlineS)}` : signal ? `killed by ${signal}` : `exit ${code}`);
    });
  });
}
