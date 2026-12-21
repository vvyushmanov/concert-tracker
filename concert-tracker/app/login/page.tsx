import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import LoginForm from './LoginForm';
import { safeCallbackUrl } from '@/lib/safeCallback';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string | string[] }>;
}) {
  const session = await auth();
  const params = await searchParams;
  
  // If already logged in, redirect to home or callback URL
  if (session) {
    redirect(safeCallbackUrl(params.callbackUrl));
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md w-full space-y-8">
        <div>
          <h2 className="mt-6 text-center text-3xl font-extrabold text-gray-900">
            Concert Tracker
          </h2>
          <p className="mt-2 text-center text-sm text-gray-600">
            Sign in to your account
          </p>
        </div>
        <LoginForm callbackUrl={safeCallbackUrl(params.callbackUrl)} />
      </div>
    </div>
  );
}
