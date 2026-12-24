/** The worst a trip takes at a border (#219), in a few words. */
import { atLeast, EASY, SURE, visaTag, type Visa } from '@/lib/trips/visas';

export type VisaTagOf = Pick<Visa, 'state' | 'by'>;

export default function VisaTag({ visa }: { visa: VisaTagOf }) {
  const color = !atLeast(visa.state, SURE) ? 'bg-red-100 text-red-800 dark:bg-red-900/60 dark:text-red-200'
    : !atLeast(visa.state, EASY) ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
    : 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200';
  return <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${color}`}>{visaTag(visa)}</span>;
}
