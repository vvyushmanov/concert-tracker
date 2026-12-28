import Image from 'next/image';
import { initial, type StandIn } from '@/lib/standIn';

const ground = 'bg-gray-200 dark:bg-gray-700';

/**
 * A concert's picture beside its text, in a list or on a card: the poster, or what stands in for it (lib/standIn.ts).
 * It says nothing the text doesn't, so screen readers pass over it.
 */
export default function ConcertPicture({ concert: { imageUrl, standIn }, width, height, sizes, className = '' }: {
  concert: { imageUrl: string | null; standIn?: StandIn | null };
  width: number;
  height: number;
  sizes?: string;
  className?: string;
}) {
  const src = imageUrl ?? standIn?.photo;
  if (src) return <Image src={src} alt="" width={width} height={height} sizes={sizes} data-picture={imageUrl ? 'poster' : 'photo'} className={`${ground} ${className}`} />;
  return (
    // The inner one lays the letter out: a class for `display` here would undo a list's `display: none`
    <div aria-hidden="true" data-picture="letter" className={`${ground} ${className} [container-type:size]`}>
      <span className="grid h-full place-items-center text-[45cqh] leading-none font-bold text-gray-600 dark:text-gray-300">{standIn && initial(standIn.name)}</span>
    </div>
  );
}

/** The same on a concert's own page and panel: the photo (of some artists we have only a logo or a cover), and whose it is, so that nobody takes it for the poster. Without one: nothing. */
export function ArtistPhoto({ standIn, sizes, className }: { standIn?: StandIn | null; sizes: string; className: string }) {
  if (!standIn?.photo) return null;
  return (
    <figure className={`relative overflow-hidden bg-gray-900 ${className}`}>
      {/* A square in a wide box: the sides are its own colors, not bars */}
      <Image src={standIn.photo} alt="" fill sizes={sizes} className="scale-110 object-cover opacity-60 blur-xl" />
      <Image src={standIn.photo} alt="" fill sizes={sizes} className="object-contain" />
      <figcaption className="absolute bottom-0 left-0 max-w-full truncate rounded-tr-lg bg-black/75 px-2.5 py-1 text-xs text-white">Artist: {standIn.name}</figcaption>
    </figure>
  );
}
