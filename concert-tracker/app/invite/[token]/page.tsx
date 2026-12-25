/** An invitation (#196): whoever has the link joins with their Google or Spotify account. Works without JavaScript. */
import { headers } from 'next/headers';
import Link from 'next/link';
import { auth } from '@/auth';
import OpenInBrowser from '@/app/components/OpenInBrowser';
import { ProviderSubmit } from '@/app/components/ProviderButtons';
import { problemText } from '@/app/login/problems';
import { openInvite } from '@/lib/invites';
import { availableProviders } from '@/lib/identities';

export const dynamic = 'force-dynamic';
/** The address is the invitation: it is for nobody else. */
export const metadata = { title: 'Invitation – Concert Tracker', referrer: 'no-referrer' as const, robots: { index: false } };

type Query = string | string[];
const link = 'font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400';

export default async function InvitePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ problem?: Query; with?: Query; username?: Query }> }) {
  const [{ token }, query, session, providers, asked] = await Promise.all([params, searchParams, auth(), availableProviders(), headers()]);
  // eslint-disable-next-line react-hooks/purity -- a server component: it renders once for each request
  const invite = await openInvite(token, Math.floor(Date.now() / 1000));
  const problem = problemText(query.problem, query.with);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-gray-50 px-4 py-12 dark:bg-gray-900">
      <div className="w-full max-w-md space-y-6">
        <p className="flex items-center justify-center gap-3 font-head text-2xl font-bold text-gray-900 dark:text-gray-100">
          <span aria-hidden="true" className="h-3 w-3 rounded-full bg-shell-brand" />
          Concert Tracker
        </p>
        {!invite ? (
          <div className="space-y-3 text-center">
            <h1 className="text-balance break-words text-3xl font-bold text-gray-900 dark:text-gray-100">This invitation is over</h1>
            <p className="text-sm text-gray-600 dark:text-gray-400">It works once, for seven days. Ask whoever sent it for a new one.</p>
            <p className="text-sm"><Link href="/login" className={link}>Sign in</Link></p>
          </div>
        ) : session ? (
          <div className="space-y-3 text-center">
            <h1 className="text-balance break-words text-3xl font-bold text-gray-900 dark:text-gray-100">You are signed in already</h1>
            <p className="text-sm text-gray-600 dark:text-gray-400">As {session.user.username}. This invitation is for somebody new. To sign in with Google or Spotify yourself, connect them in the settings.</p>
            <p className="text-sm"><Link href="/settings?tab=account" className={link}>Open the settings</Link></p>
          </div>
        ) : (
          <>
            <div className="space-y-2 text-center">
              <h1 className="text-balance break-words text-3xl font-bold text-gray-900 dark:text-gray-100">{invite.by.username} invites you</h1>
              <p className="text-sm text-gray-600 dark:text-gray-400">Upcoming concerts of the artists you listen to, on a list, a calendar and a map. You start as friends, with the same countries; you can change both later.</p>
            </div>
            {problem && <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">{problem}</p>}
            {providers.includes('google') && <OpenInBrowser userAgent={asked.get('user-agent') ?? ''} />}
            {providers.length === 0 ? (
              <p className="text-center text-sm text-gray-600 dark:text-gray-400">Nobody can join at the moment: this server has no app at Google or Spotify.</p>
            ) : (
              <form method="get" className="space-y-3">
                <input type="hidden" name="invite" value={token} />
                <label htmlFor="username" className="block text-sm font-semibold text-gray-900 dark:text-gray-100">What should others call you?</label>
                <input
                  id="username" name="username" type="text" required minLength={3} maxLength={100} autoComplete="nickname" autoCapitalize="none"
                  defaultValue={typeof query.username === 'string' ? query.username : ''}
                  className="block min-h-[44px] w-full rounded-md border border-gray-400 bg-white px-3 text-base text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-100"
                />
                {providers.map((id) => <ProviderSubmit key={id} id={id} />)}
                {providers.includes('spotify') && <p className="text-sm text-gray-600 dark:text-gray-400">Spotify works only for the few people this server&apos;s owner has put on a list there.{providers.includes('google') && ' Google works for everybody.'}</p>}
              </form>
            )}
            <p className="text-center text-sm text-gray-600 dark:text-gray-400">
              Here already? <Link href="/login?callbackUrl=/settings%3Ftab%3Daccount" className={link}>Sign in</Link> and connect your account in the settings.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
