import type { Kind, Plan } from '@/lib/regroup';
import RegroupCities from './RegroupCities';

const TITLE: Record<Kind, string> = {
  repaired: 'In the wrong city: moved',
  joins: 'Suburbs that join their city',
  alone: 'Cities of their own again',
  merged: 'One city under two names: merged',
};
const concerts = (n: number) => `${n} ${n === 1 ? 'concert' : 'concerts'}`;

/** What regrouping the cities would change, list by list, and the button that does it (lib/regroup.ts). */
export default function CityGroups({ plan }: { plan: Plan }) {
  const moves = plan.changes.flatMap((c) => c.moves.map((m) => ({ ...m, code: c.code, to: c.name })));
  const lists = (Object.keys(TITLE) as Kind[]).map((kind) => ({
    title: TITLE[kind],
    lines: moves.filter((m) => m.kind === kind).sort((a, b) => b.concerts - a.concerts)
      .map((m) => ({ key: m.mappingId, text: `${m.spelling} (${m.code}): ${m.from} → ${m.to}, ${concerts(m.concerts)}${m.km === null ? '' : `, ${m.km} km`}, ${m.reason}` })),
  }));
  lists.unshift({
    title: 'Grouped today, a city of its own by the rule: they stay',
    lines: [...plan.apart].sort((a, b) => b.concerts - a.concerts)
      .map((a) => ({ key: a.mappingId, text: `${a.spelling} (${a.code}), ${a.inhabitants.toLocaleString('en')} inhabitants, in ${a.city}, ${a.km} km, ${concerts(a.concerts)}` })),
  });
  lists.push({
    title: 'Put in their place on the map',
    lines: [...plan.corrections].sort((a, b) => b.concerts - a.concerts)
      .map((c) => ({ key: c.mappingId, text: `${c.spelling} (${c.code}), ${concerts(c.concerts)}${c.km === null ? ', no place yet' : `, ${c.km} km off`}` })),
  });
  lists.push({
    title: 'Not known to the list of places: they stay',
    lines: plan.left.map((l, i) => ({ key: i, text: `${l.spelling} (${l.code}) in ${l.city}, ${concerts(l.concerts)}` })),
  });
  const keys = [...plan.changes.map((c) => c.key), ...plan.corrections.map((c) => c.key)];

  return (
    <>
      {keys.length === 0 ? (
        <p className="mb-4 text-gray-600 dark:text-gray-400">Every city is where it belongs.</p>
      ) : (
        <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
          A city has its suburbs, too. Nothing changes before you press the button, and it can&apos;t be undone. Concerts that
          turn out to be one show are merged after the next crawl.
        </p>
      )}
      {lists.filter((l) => l.lines.length > 0).map((list) => (
        <details key={list.title} className="mb-3">
          <summary className="cursor-pointer font-medium">{list.title} ({list.lines.length})</summary>
          <ul className="mt-2 space-y-1 text-sm text-gray-600 dark:text-gray-400">
            {list.lines.map((line) => <li key={line.key} className="break-words">{line.text}</li>)}
          </ul>
        </details>
      ))}
      <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
        Places: <a href="https://www.geonames.org" target="_blank" rel="noopener noreferrer" className="text-blue-700 underline dark:text-blue-400">GeoNames</a> (CC BY 4.0)
      </p>
      <RegroupCities keys={keys} moves={moves.length} />
    </>
  );
}
