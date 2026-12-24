/** At the bottom of the screen: what has just happened, with one thing to do about it, and a page's own bar (#216, #217). */
import type { ReactNode } from 'react';
import { X } from 'lucide-react';

export interface Message {
  text: string;
  button?: string;
  onPress?: () => void;
  /** Without it the message stays. */
  onClose?: () => void;
}

export default function Bottom({ message, children }: { message: Message | null; children?: ReactNode }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[var(--bar-bottom)] z-30">
      <div role="status" className="flex justify-center px-4 pb-3">
        {message && (
          <div className="pointer-events-auto flex max-w-full items-center gap-1 rounded-xl bg-gray-900 px-4 text-sm text-white shadow-lg ring-1 ring-white/20 dark:bg-gray-700">
            <span className="min-w-0 break-words py-3">{message.text}</span>
            {message.button && <button type="button" onClick={message.onPress} className="-mr-1 min-h-[44px] flex-none px-3 font-semibold underline underline-offset-2">{message.button}</button>}
            {message.onClose && <button type="button" onClick={message.onClose} aria-label="Close" className="-mr-4 grid h-11 w-10 flex-none place-items-center"><X aria-hidden="true" className="h-4 w-4" /></button>}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
