import NextAuth, { CredentialsSignin } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { cookies } from 'next/headers';
import { userOf } from '@/lib/oauth/ticket';
import { prisma } from '@/lib/prisma';
import { followUser } from '@/lib/sessionUser';
import { checkSignIn, clientAddress, DEVICE_COOKIE, DEVICE_COOKIE_AGE, deviceCookie } from '@/lib/signIn';
import { signInLimit, waitCode } from '@/lib/signInLimit';

/** The sign-in page shows the wait (LoginForm). */
class TooManyAttempts extends CredentialsSignin {
  constructor(wait: number) {
    super();
    this.code = waitCode(wait);
  }
}

/** This browser is one the user signs in on: others' wrong passwords don't keep them out here (lib/signIn.ts). */
async function rememberDevice(username: string, request: Request) {
  (await cookies()).set(DEVICE_COOKIE, await deviceCookie(username), {
    httpOnly: true,
    sameSite: 'lax',
    secure: new URL(request.url).protocol === 'https:',
    path: '/api/auth',
    maxAge: DEVICE_COOKIE_AGE,
  });
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    Credentials({
      credentials: {
        username: { label: 'Username', type: 'text' },
        password: { label: 'Password', type: 'password' }
      },
      async authorize(credentials, request) {
        const { username, password } = credentials ?? {};
        if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
          return null;
        }

        const { user, wait } = await checkSignIn(
          {
            username,
            password,
            address: clientAddress(request.headers),
            deviceCookie: (await cookies()).get(DEVICE_COOKIE)?.value,
          },
          { limit: signInLimit, findUser: (name) => prisma.user.findUnique({ where: { username: name } }) }
        );
        if (wait) throw new TooManyAttempts(wait);
        if (!user) return null;

        await rememberDevice(user.username, request);
        return {
          id: user.id.toString(),
          name: user.username,
          role: user.role,
        };
      }
    }),
    // Google and Spotify (#196). Only lib/oauth/flow.ts can make a ticket.
    Credentials({
      id: 'identity',
      credentials: { ticket: {} },
      async authorize(credentials, request) {
        const userId = typeof credentials?.ticket === 'string' ? await userOf(credentials.ticket) : null;
        const user = userId === null ? null : await prisma.user.findUnique({ where: { id: userId } });
        if (!user) return null;
        await rememberDevice(user.username, request);
        return { id: user.id.toString(), name: user.username, role: user.role };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id as string;
        token.role = user.role;
        token.username = user.name; // user.name contains the username
        return token;
      }
      return followUser(token, prisma);
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as string;
        session.user.username = token.username as string;
      }
      return session;
    }
  },
  pages: {
    signIn: '/login',
  },
  events: {
    async signIn({ user }) {
      // Optional: log successful logins
      console.log(`User ${user.name} signed in`);
    },
  },
  logger: {
    error(code, ...message) {
      // Expected for invalid login attempts: no stack trace
      if (code instanceof CredentialsSignin) {
        console.log(code instanceof TooManyAttempts ? 'Login attempt refused: too many failed ones' : 'Failed login attempt');
      } else {
        console.error(code, ...message);
      }
    },
    warn(code) {
      console.warn(code);
    },
    debug(code, ...message) {
      // Suppress debug logs in production
      if (process.env.NODE_ENV === 'development') {
        console.log(code, ...message);
      }
    },
  },
});
