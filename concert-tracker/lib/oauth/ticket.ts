/**
 * From the way back from Google or Spotify to a session (#196): the server says to itself who has
 * just proved who they are (the `identity` provider in auth.ts). It never leaves the server, and is
 * good for a minute. No node:crypto: the middleware loads auth.ts too.
 */
import { decode, encode } from 'next-auth/jwt';

const sealed = () => ({ secret: process.env.AUTH_SECRET!, salt: 'identity-ticket' });

export const ticketFor = (userId: number) => encode({ ...sealed(), token: { userId }, maxAge: 60 });

export async function userOf(ticket: string): Promise<number | null> {
  try {
    const userId = (await decode({ ...sealed(), token: ticket }))?.userId;
    return typeof userId === 'number' ? userId : null;
  } catch {
    return null;
  }
}
