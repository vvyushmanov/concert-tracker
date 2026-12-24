/** Where the entry rules come from, and of when they are (#219). The licence of the data asks for the names and the links. */
import { format } from 'date-fns';
import { concertDay } from '@/lib/concertDates';
import type { PassportInfo } from '@/lib/trips/visaSettings';

const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

export default function RulesFrom({ passport: { name, article, asOf }, className = '' }: { passport: PassportInfo; className?: string }) {
  return (
    <p className={`text-sm text-gray-600 dark:text-gray-400 ${className}`}>
      For a passport of {name}, by <a href={article} target="_blank" rel="noopener noreferrer" className={link}>Wikipedia&rsquo;s article</a> of {format(concertDay(asOf), 'd MMMM yyyy')}, shortened
      (by its contributors, <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer" className={link}>CC BY-SA 4.0</a>). It may be wrong or out of date: check with the embassy before you book.
    </p>
  );
}
