/** What a trip takes at the borders (#219): a card on its page. */
import Link from 'next/link';
import type { TripData } from '@/lib/trips/load';
import { visasFor, type Plan } from '@/lib/trips/rules';
import { visaText } from '@/lib/trips/visas';
import RulesFrom from './RulesFrom';
import VisaTag from './VisaTag';

const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

export default function Visas({ plan, trip: { rules, passport } }: { plan: Plan; trip: TripData }) {
  if (plan.out <= rules.today) return null; // on the way already
  const visas = visasFor(plan, rules);
  /** The way in leads through another country than the concert's. */
  const airports = [plan.picks[0], plan.picks[plan.picks.length - 1]].flatMap((c) => (c?.way.lands && c.way.lands !== c.city.country ? [{ to: c.way.to, area: rules.visas?.[c.way.lands]?.area }] : []));
  const only = (area: string) => !plan.picks.some((c) => rules.visas?.[c.city.country]?.area === area);
  return (
    <section aria-labelledby="visas-title" className="rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="visas-title" className="text-lg font-semibold">Visas</h2>
      {passport ? (
        <>
          <ul className="mt-2 grid gap-3">
            {visas.map((v) => {
              const airport = only(v.entry.area) && airports.find((a) => a.area === v.entry.area);
              return (
                <li key={v.entry.area}>
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><b className="font-semibold">{v.entry.name}</b><VisaTag visa={v} /></p>
                  <p className="text-sm text-gray-700 dark:text-gray-300">{visaText(v)}.{airport && ` The nearest airport, ${airport.to}, is there.`}</p>
                </li>
              );
            })}
          </ul>
          <RulesFrom passport={passport} className="mt-3" />
          <p className="mt-1 text-sm"><Link href="/settings#visas" className={`inline-flex min-h-[44px] items-center ${link}`}>My passport and visas</Link></p>
        </>
      ) : (
        <p className="mt-2 text-sm"><Link href="/settings#visas" className={link}>Set your passport</Link>, and your trips say whether they take a visa and by when to apply. Only you see it.</p>
      )}
    </section>
  );
}
