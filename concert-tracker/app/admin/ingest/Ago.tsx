import { formatDistance } from 'date-fns';

/** "3 hours ago", the exact time on hover. Drawn on the server only: a browser's own clock would disagree. */
export default function Ago({ unix, now }: { unix: number; now: number }) {
  const iso = new Date(unix * 1000).toISOString();
  return (
    <time dateTime={iso} title={`${iso.slice(0, 16).replace('T', ' ')} UTC`}>
      {formatDistance(unix * 1000, now * 1000, { addSuffix: true })}
    </time>
  );
}
