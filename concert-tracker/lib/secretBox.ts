/**
 * Encrypts what must not be readable in a copy of the database, such as a login at another
 * service. The key comes from AUTH_SECRET, which every server has of its own: elsewhere, or
 * after it was changed, the text can't be opened, and the user connects again. Server only.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

const IV = 12;
const TAG = 16;

function key(purpose: string): Buffer {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET is not set');
  return Buffer.from(hkdfSync('sha256', secret, '', purpose, 32));
}

/** `purpose`: a text sealed for one can't be opened for another. */
export function seal(text: string, purpose: string): string {
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', key(purpose), iv);
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
}

/** Null: sealed with another secret, or changed since. */
export function open(sealed: string, purpose: string): string | null {
  try {
    const all = Buffer.from(sealed, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key(purpose), all.subarray(0, IV), { authTagLength: TAG });
    cipher.setAuthTag(all.subarray(IV, IV + TAG));
    return Buffer.concat([cipher.update(all.subarray(IV + TAG)), cipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
