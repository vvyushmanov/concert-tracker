import { useRouter } from 'next/navigation';
import type { Tells } from '@/lib/trips/tell';
import { send } from '../send';
import { carryOver } from '../useRefresh';

type Said = { name: string } | { notes: string } | { tell: Partial<Tells> } | { turnDown: number } | { shown: boolean };

/** What can be done with a saved trip apart from its plan. */
export function useSaved({ id, name }: { id: number; name: string }, refresh: () => void) {
  const router = useRouter();
  /** false: it isn't saved. null: no answer came back, so nobody knows. */
  const describe = async (said: Said): Promise<boolean | null> => {
    // An answer that got lost: sent once more, it changes nothing if the first one had arrived
    const answer = await send(`/${id}`, 'PATCH', said) ?? await send(`/${id}`, 'PATCH', said);
    if (answer?.ok) refresh();
    return answer && answer.ok;
  };
  /** Goes to the list, which offers to bring the trip back. false: it isn't deleted. */
  const remove = async (): Promise<boolean> => {
    const answer = await send(`/${id}`, 'DELETE');
    if (!answer?.ok && answer?.status !== 404) return false;
    carryOver({ text: `“${name}” deleted`, deleted: id });
    router.replace('/trips');
    return true;
  };
  return { describe, remove };
}
