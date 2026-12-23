import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import Invites from './Invites';
import UsersManagement from './UsersManagement';

export default async function AdminUsersPage() {
  const session = await auth();
  
  if (!session) {
    redirect('/login?callbackUrl=/admin/users');
  }

  if (session.user.role !== 'ADMIN') {
    redirect('/');
  }

  return (
    <div className="py-6 sm:py-8 bg-gray-50 dark:bg-gray-900 min-h-page">
      <div className="page-column">
        <div className="mb-8">
          <h1 className="text-4xl font-bold mb-2">Users</h1>
          <p className="text-gray-600 dark:text-gray-400">
            Create and manage user accounts
          </p>
        </div>

        <Invites />
        <UsersManagement />
      </div>
    </div>
  );
}
