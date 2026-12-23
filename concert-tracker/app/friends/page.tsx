import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import { availableProviders } from '@/lib/identities';
import FriendsClient from './FriendsClient';

export default async function FriendsPage() {
  const session = await auth();
  
  if (!session?.user?.id) {
    redirect('/api/auth/signin');
  }
  
  // Without an app at Google or Spotify nobody could join. An admin gets to see that, and where to change it.
  const canInvite = session.user.role === 'ADMIN' || (await availableProviders()).length > 0;
  return <FriendsClient canInvite={canInvite} />;
}
