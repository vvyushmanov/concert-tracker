import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import { serverToday } from '@/lib/concertDates';
import { getCountryNames } from '@/lib/storedCountryNames';
import { nearHomeText } from '@/lib/distance';
import { getHome } from '@/lib/homeCity';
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
  const [home, countryNames] = await Promise.all([getHome(userId), getCountryNames()]);

  return <MapClient userId={userId} nearHome={nearHomeText(home)} countryNames={countryNames} serverToday={serverToday()} />;
}
