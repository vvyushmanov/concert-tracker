/**
 * MariaDB refuses a write (error 1020) when a row it depends on changed since its
 * transaction began. A new mark depends on the user's own row, which the report of
 * their visit changes at about the same moment (#116). Nothing was written then, and
 * the same write a moment later works.
 *
 * `write`: one Prisma call or one `$transaction`, so that it starts afresh every time.
 */
export async function retryWrite<T>(write: () => Promise<T>, attempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (e) {
      if (attempt >= attempts || !isConflict(e)) throw e;
      await new Promise((resolve) => setTimeout(resolve, attempt * (10 + Math.random() * 20)));
    }
  }
}

/** P2034: Prisma's own name for a write conflict or a deadlock. It has none for 1020. */
const isConflict = (e: unknown) =>
  e instanceof Error && ((e as { code?: unknown }).code === 'P2034' || /\bcode: 1020\b/.test(e.message));
