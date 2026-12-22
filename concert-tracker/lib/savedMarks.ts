/**
 * The marks saved since the browser loaded the app (#109). Back brings a page
 * up from Next.js's router cache with the props of its first render: a mark
 * made since then is missing there. Lists put it back from here.
 */
import type { ConcertStatus } from './concertStatus';

/** The user's state on a concert, as the server answered. */
export interface ConcertUserState {
  id: number;
  status?: ConcertStatus;
  notes: string | null;
  isPrivate: boolean;
  /** performance.now() when the request that read this state was sent. */
  readAt: number;
}

/** A page rendered while the save was running may have read the old mark. */
const RENDER_MS = 5000;

const saved = new Map<number, ConcertUserState & { savedAt: number }>();
/** When each list from the server was first shown: Back shows the same object again. */
const firstShown = new WeakMap<object, number>();
const listeners = new Set<(state: ConcertUserState) => void>();
let version = 0;

/**
 * `changed`: the fields this save was about. When another save ended while it
 * was running, the rest of its answer may be older than what is known here.
 */
export function rememberSaved(answer: ConcertUserState, changed: ('status' | 'notes' | 'isPrivate')[], now = performance.now()): void {
  const known = saved.get(answer.id);
  const state = { ...answer };
  if (known && known.savedAt > answer.readAt) {
    if (!changed.includes('status')) state.status = known.status;
    if (!changed.includes('notes')) state.notes = known.notes;
    if (!changed.includes('isPrivate')) state.isPrivate = known.isPrivate;
  }
  saved.set(state.id, { ...state, savedAt: now });
  version++;
  listeners.forEach((listener) => listener(state));
}

/** Called after every save, wherever it was made. Returns the unsubscribe function. */
export function onSaved(listener: (state: ConcertUserState) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const savedVersion = () => version;

/** A list from the server with the marks saved after it was first shown. */
export function withSavedMarks<T extends { id: number; status: ConcertStatus }>(list: T[], now = performance.now()): T[] {
  const shown = firstShown.get(list) ?? now;
  firstShown.set(list, shown);
  const newer = (id: number) => {
    const state = saved.get(id);
    return state && state.savedAt > shown - RENDER_MS ? state : null;
  };
  if (!list.some((c) => newer(c.id))) return list;
  return list.map((c) => {
    const state = newer(c.id);
    return state ? { ...c, status: state.status ?? c.status, notes: state.notes, isPrivate: state.isPrivate } : c;
  });
}
