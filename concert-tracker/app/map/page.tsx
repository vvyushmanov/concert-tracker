import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import { serverToday } from '@/lib/concertDates';
import { getCountryNames } from '@/lib/storedCountryNames';
import { nearHomeText } from '@/lib/distance';
import { getHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import MapClient from './MapClient';

export const metadata = {
  title: 'Concert Map',
  description: 'Interactive map of upcoming concerts with friends',
};

export default async function MapPage() {
  const session = await auth();
  
  if (!session) {
    redirect('/login?callbackUrl=/map');
  }

  const userId = parseInt(session.user.id);
  const [home, countryNames, favorites] = await Promise.all([
    getHome(userId),
    getCountryNames(),
    prisma.userArtist.count({ where: { userId, favorite: true } }),
  ]);

  return (
    <MapClient
      userId={userId}
      nearHome={nearHomeText(home)}
      hasFavorites={favorites > 0}
      countryNames={countryNames}
      serverToday={serverToday()}
    />
  );
}
