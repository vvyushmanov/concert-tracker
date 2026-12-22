import { auth } from '@/auth';
import { redirect } from 'next/navigation';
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
    <div className="px-4 py-8 sm:px-8 bg-gray-50 dark:bg-gray-900 min-h-page">
      <div className="max-w-7xl mx-auto">
        <div className="mb-8">
          <h1 className="text-4xl font-bold mb-2">Users</h1>
          <p className="text-gray-600 dark:text-gray-400">
            Create and manage user accounts
          </p>
        </div>

        <UsersManagement />
      </div>
    </div>
  );
}
