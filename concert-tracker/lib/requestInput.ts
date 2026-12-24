/** What a request says, read so that a wrong one gets an answer of 400 and is no error of the server. */

/** An id: a whole number that fits its column, also as text. Null: anything else. */
export function idFrom(value: unknown): number | null {
  const id = typeof value === 'string' && /^\d{1,10}$/.test(value.trim()) ? Number(value) : value;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 && id < 2 ** 31 ? id : null;
}

/** The body. Null: it is no JSON. */
export const jsonFrom = (request: Request): Promise<any> => request.json().catch(() => null);
