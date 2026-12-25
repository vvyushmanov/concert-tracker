import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import { lookingForSafely } from '@/lib/concertSearch/soon';
import SettingsClient from './SettingsClient';

export default async function SettingsPage() {
  const session = await auth();
  
  if (!session) {
    redirect('/login?callbackUrl=/settings');
  }

  const isAdmin = session.user.role === 'ADMIN';

  return <SettingsClient isAdmin={isAdmin} search={await lookingForSafely(parseInt(session.user.id))} />;
}
