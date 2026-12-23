/** Checking a username and password (auth.ts), within the limit on failed attempts (signInLimit.ts). */
import bcrypt from 'bcryptjs';
import { decode, encode } from 'next-auth/jwt';
import { foldUsername, signInKeys, type SignInLimit } from './signInLimit';

/** A hash nobody has the password of, as slow to check as a real one. */
const NOBODY = '$2a$10$ZtNboZsuuhrak3HPXAM0CunuN2S1NhRxVJMMj/P82JFPkG5e.6z5O';

export interface Attempt {
  username: string;
  password: string;
  /** See clientAddress. */
  address: string | null;
  /** The cookie of a device somebody has signed in on. */
  deviceCookie?: string;
}

/**
 * The user, or null for a wrong name or password, or how long to wait. An unknown username gets the
 * same answers as a known one, after the same work.
 */
export async function checkSignIn<U extends { username: string; hashedPassword: string }>(
  { username, password, address, deviceCookie }: Attempt,
  { limit, findUser }: { limit: SignInLimit; findUser: (username: string) => Promise<U | null> }
): Promise<{ user: U | null; wait: number }> {
  const name = foldUsername(username);
  const attempt = limit.begin(signInKeys(name, address, await knownDevice(deviceCookie, name)));
  if (attempt.wait) return { user: null, wait: attempt.wait };

  try {
    const found = await findUser(username);
    // The database may take more spellings for one name than foldUsername does; each would have a
    // count of its own.
    const user = found && foldUsername(found.username) === name ? found : null;
    // A user without a password (#196) has '' there: they are told the same, after the same work.
    const valid = await bcrypt.compare(password, user?.hashedPassword || NOBODY);
    if (!user?.hashedPassword || !valid) return { user: null, wait: 0 };
    attempt.succeeded();
    return { user, wait: 0 };
  } catch (error) {
    attempt.cancel(); // no database: nobody's wrong password
    throw error;
  }
}

/**
 * The client's address, where it can be trusted: SIGN_IN_LIMIT_BY_ADDRESS=true says that every
 * request comes through a proxy that writes X-Forwarded-For itself. Without one the header is the
 * client's word, or everybody has the same address: a stranger could make others wait.
 */
export function clientAddress(headers: Headers): string | null {
  if (process.env.SIGN_IN_LIMIT_BY_ADDRESS !== 'true') return null;
  // The last one is what the nearest proxy saw.
  return headers.get('x-forwarded-for')?.split(',').pop()?.trim() || null;
}

export const DEVICE_COOKIE = 'known-device';
export const DEVICE_COOKIE_AGE = 365 * 24 * 3600;
const sealed = () => ({ secret: process.env.AUTH_SECRET!, salt: DEVICE_COOKIE });

/** Says that this user has signed in on this device. It opens nothing: it only has its own count of failures. */
export const deviceCookie = (username: string) =>
  encode({ ...sealed(), token: { name: foldUsername(username), device: crypto.randomUUID() }, maxAge: DEVICE_COOKIE_AGE });

/** The device's id if its cookie is ours, not expired and for this user. */
async function knownDevice(cookie: string | undefined, name: string): Promise<string | null> {
  if (!cookie) return null;
  try {
    const token = await decode({ ...sealed(), token: cookie });
    return token?.name === name && typeof token.device === 'string' ? token.device : null;
  } catch {
    return null; // made up, or from before the secret changed
  }
}
