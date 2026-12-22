import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import GlobalSettings from './GlobalSettings';

export default async function AdminSettingsPage() {
  const session = await auth();

  if (!session) {
    redirect('/login?callbackUrl=/admin/settings');
  }
  if (session.user.role !== 'ADMIN') {
    redirect('/');
  }

  return (
    <div className="min-h-page bg-gray-50 dark:bg-gray-900">
      <div className="page-column py-6 sm:py-8">
        <div className="max-w-4xl">
        <h1 className="mb-2 text-4xl font-bold">Global settings</h1>
        <p className="mb-6 text-gray-600 dark:text-gray-400">API keys, countries and maintenance for the whole app</p>
        <GlobalSettings />
        </div>
      </div>
    </div>
  );
}
