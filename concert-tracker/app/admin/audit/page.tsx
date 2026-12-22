import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import AuditLog from './AuditLog';

export default async function AdminAuditPage() {
  const session = await auth();

  if (!session) {
    redirect('/login?callbackUrl=/admin/audit');
  }
  if (session.user.role !== 'ADMIN') {
    redirect('/');
  }

  return (
    <div className="min-h-page bg-gray-50 dark:bg-gray-900">
      <div className="page-column py-6 sm:py-8">
        <div className="max-w-4xl">
        <h1 className="mb-2 text-4xl font-bold">Audit log</h1>
        <p className="mb-6 text-gray-600 dark:text-gray-400">Every change to the global settings: who changed what, and when</p>
        <AuditLog />
        </div>
      </div>
    </div>
  );
}
