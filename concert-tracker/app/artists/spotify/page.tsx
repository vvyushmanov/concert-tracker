import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { auth } from '@/auth';
import { getSpotifyState } from '@/lib/spotify/account';
import SpotifyArtists from './SpotifyArtists';

export const dynamic = 'force-dynamic';

/** Pick artists to follow from the user's Spotify (#179). */
export default async function SpotifyArtistsPage() {
  const session = await auth();
  if (!session) redirect('/login');
  const { available, account, plays } = await getSpotifyState(parseInt(session.user.id));
  return (
    <div className="min-h-page bg-gray-50 py-6 dark:bg-gray-900 sm:py-8">
      <div className="page-column">
        <Link href="/artists" className="mb-6 inline-flex items-center gap-1.5 text-blue-600 hover:underline dark:text-blue-400">
          <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
          Back to Artists
        </Link>
        <h1 className="text-3xl font-bold">Artists from Spotify</h1>
        <SpotifyArtists available={available} connected={account !== null && account.trouble !== 'ended'} lacks={account?.lacks ?? false} hasPlays={plays !== null} />
      </div>
    </div>
  );
}
