/**
 * The one sign of waiting (#419), wherever the app does. All of it but <Busy> appears only after a moment, so that a quick
 * answer doesn't flicker (`waiting-late` in globals.css), and stands still for whoever asked for less motion.
 * ESLint refuses a "Loading…" in plain text.
 *
 *   <Waiting>Looking for flights…</Waiting>   a line: what is being waited for, and how far it is where that is known
 *   {saving ? <Busy>Saving…</Busy> : 'Save'}  in a button
 *   <Shapes rows={3} className="h-16">Loading your trips…</Shapes>   where a list or a card will be, as high as that
 *   <Progress value={0.4} />                  the bar by itself; without a value: nobody knows how far
 */
import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

export const Spinner = ({ className = 'h-4 w-4' }: { className?: string }) => (
  <Loader2 aria-hidden="true" className={`flex-none animate-spin motion-reduce:animate-none ${className}`} />
);

export const Busy = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex items-center justify-center gap-2"><Spinner />{children}</span>
);

export const Progress = ({ value, max = 1, label }: { value?: number; max?: number; label?: string }) => (
  <progress
    value={value} max={max} aria-label={label} aria-hidden={label ? undefined : true}
    className="block h-2 w-full appearance-none overflow-hidden rounded-full bg-gray-200 indeterminate:animate-pulse indeterminate:bg-blue-300 motion-reduce:animate-none dark:bg-gray-600 dark:indeterminate:bg-blue-700 [&::-moz-progress-bar]:bg-blue-600 [&:indeterminate::-moz-progress-bar]:bg-transparent [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-blue-600 dark:[&::-moz-progress-bar]:bg-blue-400 dark:[&::-webkit-progress-value]:bg-blue-400"
  />
);

/**
 * `steps`: a bar, and how far it is in words, which a screen reader isn't told each time.
 * `isSaid={false}` inside something that is a `status` already, or it would be read out twice.
 */
export default function Waiting({ children, steps, isSaid = true, className = '' }: {
  children: ReactNode; steps?: { done: number; of: number; text: string }; isSaid?: boolean; className?: string;
}) {
  return (
    <span role={isSaid ? 'status' : undefined} data-waiting className={`waiting-late flex min-w-0 items-start gap-2.5 text-left text-sm text-gray-800 dark:text-gray-200 ${className}`}>
      <Spinner className="h-5 w-5 text-blue-700 dark:text-blue-400" />
      <span className={`min-w-0 break-words ${steps ? 'max-w-sm flex-1' : ''}`}>
        {children}
        {steps && <span aria-hidden="true" className="mt-1 grid gap-1.5 text-gray-600 dark:text-gray-400">{steps.text}<Progress value={steps.done} max={steps.of} /></span>}
      </span>
    </span>
  );
}

/** `className`: the height of one, and what else it looks like. */
export function Shapes({ children, rows = 1, className = 'h-11' }: { children: ReactNode; rows?: number; className?: string }) {
  return (
    <div role="status" data-waiting className="waiting-late grid gap-3">
      <span className="sr-only">{children}</span>
      {Array.from({ length: rows }, (_, i) => <span key={i} aria-hidden="true" className={`block animate-pulse rounded-lg bg-gray-200 motion-reduce:animate-none dark:bg-gray-700 ${className}`} />)}
    </div>
  );
}
