/**
 * MariaDB refuses a write (error 1020) when a row it depends on changed since its
 * transaction began. A new mark depends on the user's own row, which the report of
 * their visit changes at about the same moment (#116). Nothing was written then, and
 * the same write a moment later works.
 *
 * The same goes for a row that someone else inserts between the look-up and the insert
 * (P2002): an upsert does both, too. The second time it is found (#68). And for one that is deleted
 * between the look-up and the insert of what belongs to it (P2003): a concert that was merged away.
 *
 * `write`: one Prisma call, a look-up and its insert, or one `$transaction`, so that it
 * starts afresh every time. database/transaction.py does this for the Python scripts.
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

/** P2034: Prisma's own name for a write conflict or a deadlock. It has none for 1020, and for a raw query for neither. */
const isConflict = (e: unknown) =>
  e instanceof Error &&
  (['P2002', 'P2003', 'P2034'].includes(String((e as { code?: unknown }).code)) || /\bcode: `?(1020|1213)\b/i.test(e.message));
