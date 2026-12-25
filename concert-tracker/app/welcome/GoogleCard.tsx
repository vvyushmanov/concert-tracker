/** The setup's last step (#359): Google as one more way in. */
import { ProviderLogo } from '@/app/components/ProviderButtons';
import { ENDED } from '@/app/settings/googleEnded';

export default function GoogleCard({ offer, ended }: {
  /** Null: it is connected. */
  offer: { password: boolean } | null;
  /** How the way there ended (lib/oauth/flow.ts). */
  ended: string | null;
}) {
  const end = ended && Object.hasOwn(ENDED, ended) ? ENDED[ended] : null;
  return (
    <section aria-labelledby="google-title" className="rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
      <h2 id="google-title" className="flex items-center gap-2.5 text-lg font-semibold"><ProviderLogo id="google" />{offer ? 'Sign in with Google, too' : 'Google'}</h2>
      {end && <p role={end.ok ? 'status' : 'alert'} className={`mt-2 text-sm ${end.ok ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-400'}`}>{end.text}</p>}
      {offer && (
        <>
          <p className="mt-2 text-sm">
            {offer.password ? 'A second way in, for when you forget your password.' : 'A second way in. You have no password: if the other one ever fails, only an admin can let you in again.'}
          </p>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">The app learns who you are and your email address. It sees no mail, calendar or contacts.</p>
          {/* Not a Link: it leaves the site */}
          <a href="/api/google/connect?to=setup" className="mt-3 inline-flex min-h-[44px] items-center rounded-md bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800">Connect Google</a>
        </>
      )}
    </section>
  );
}
