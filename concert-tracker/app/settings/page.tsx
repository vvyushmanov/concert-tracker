import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import SettingsClient from './SettingsClient';

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[]; spotify?: string | string[] }> }) {
  const session = await auth();
  
  if (!session) {
    redirect('/login?callbackUrl=/settings');
  }

  const isAdmin = session.user.role === 'ADMIN';
  const { tab, spotify } = await searchParams;

  return <SettingsClient isAdmin={isAdmin} tab={typeof tab === 'string' ? tab : undefined} spotify={typeof spotify === 'string' ? spotify : undefined} />;
}
