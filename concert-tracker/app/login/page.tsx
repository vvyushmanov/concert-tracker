import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import OpenInBrowser from '@/app/components/OpenInBrowser';
import { ProviderLink } from '@/app/components/ProviderButtons';
import LoginForm from './LoginForm';
import { problemText } from './problems';
import { availableProviders } from '@/lib/identities';
import { safeCallbackUrl } from '@/lib/safeCallback';

type Query = string | string[];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: Query; problem?: Query; with?: Query }>;
}) {
  const session = await auth();
  const params = await searchParams;
  const callbackUrl = safeCallbackUrl(params.callbackUrl);
  
  // If already logged in, redirect to home or callback URL
  if (session) {
    redirect(callbackUrl);
  }

  const [providers, asked] = await Promise.all([availableProviders(), headers()]);
  const problem = problemText(params.problem, params.with);

  return (
    <div className="min-h-dvh flex items-center justify-center bg-gray-50 py-12 px-4 sm:px-6 lg:px-8 dark:bg-gray-900">
      <div className="max-w-md w-full space-y-8">
        <div>
          <h1 className="flex items-center justify-center gap-3 text-4xl font-bold text-gray-900 dark:text-gray-100">
            <span aria-hidden="true" className="h-4 w-4 rounded-full bg-shell-brand" />
            Concert Tracker
          </h1>
          <p className="mt-2 text-center text-sm text-gray-600 dark:text-gray-400">
            Sign in to your account
          </p>
        </div>
        {problem && <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">{problem}</p>}
        {providers.includes('google') && <OpenInBrowser userAgent={asked.get('user-agent') ?? ''} />}
        {providers.length > 0 && (
          <div className="space-y-3">
            {providers.map((id) => <ProviderLink key={id} id={id} callbackUrl={callbackUrl} ask={problem !== null} />)}
            <p className="flex items-center gap-3 pt-3 text-sm text-gray-600 before:h-px before:flex-1 before:bg-gray-300 after:h-px after:flex-1 after:bg-gray-300 dark:text-gray-400 dark:before:bg-gray-600 dark:after:bg-gray-600">or</p>
          </div>
        )}
        <LoginForm callbackUrl={callbackUrl} />
      </div>
    </div>
  );
}
