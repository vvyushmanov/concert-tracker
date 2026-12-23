/** "Continue with Google" and "Continue with Spotify" (#196): on the sign-in page as links, on an invitation as buttons of its form. */
import type { ProviderId } from '@/lib/identities';

// The logos as Google and Spotify want them: in their own colours, on white or on Google's dark.
const LOGO: Record<ProviderId, React.ReactNode> = {
  google: (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="h-5 w-5 flex-none">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  ),
  spotify: (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 flex-none">
      <path fill="#1ED760" d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
    </svg>
  ),
};
export const PROVIDER_NAME: Record<ProviderId, string> = { google: 'Google', spotify: 'Spotify' };
export const providerConnect = (id: ProviderId) => `/api/${id}/connect`;

const look = 'flex min-h-[44px] w-full items-center justify-center gap-3 rounded-md border border-[#747775] bg-[#ffffff] px-4 text-sm font-semibold text-[#1f1f1f] hover:bg-[#f2f2f2] dark:border-[#8e918f] dark:bg-[#131314] dark:text-[#e3e3e3] dark:hover:bg-[#28292a] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const label = (id: ProviderId) => <>{LOGO[id]}Continue with {PROVIDER_NAME[id]}</>;

/** Not a Link: it leaves the site, and looking ahead at it would start signing in. `ask`: with another account than the last time, perhaps. */
export const ProviderLink = ({ id, callbackUrl, ask }: { id: ProviderId; callbackUrl: string; ask: boolean }) => (
  <a href={`${providerConnect(id)}?${new URLSearchParams({ to: 'sign-in', callbackUrl, ...(ask && { ask: '1' }) })}`} className={look}>{label(id)}</a>
);
/** Sends the form around it there. */
export const ProviderSubmit = ({ id }: { id: ProviderId }) => <button type="submit" formAction={providerConnect(id)} className={look}>{label(id)}</button>;
export const ProviderLogo = ({ id }: { id: ProviderId }) => LOGO[id];
