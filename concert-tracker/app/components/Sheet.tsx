'use client';

/**
 * Filters or a list: part of the page on a wide screen, a bottom sheet over it on a narrow
 * one (the concerts page, the calendar, the map). It is the same element in both, so what was
 * typed in it stays. The page brings the button that opens it, and hides it on wide screens.
 */

import { forwardRef, useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';

/** Below which width it is a sheet. Whole class names: Tailwind finds them here. */
const BELOW = {
  md: {
    wide: '(min-width: 768px)',
    sheetOnly: 'md:hidden',
    closed: 'max-md:hidden',
    open: 'max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-[60] max-md:max-h-[85dvh] max-md:overflow-y-auto max-md:overscroll-contain max-md:flex max-md:flex-col max-md:items-stretch max-md:gap-4 max-md:rounded-t-2xl max-md:bg-white max-md:dark:bg-gray-900 max-md:px-4 max-md:shadow-[0_-10px_40px_rgba(0,0,0,0.35)]',
  },
  lg: {
    wide: '(min-width: 1024px)',
    sheetOnly: 'lg:hidden',
    closed: 'max-lg:hidden',
    open: 'max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-[60] max-lg:max-h-[85dvh] max-lg:overflow-y-auto max-lg:overscroll-contain max-lg:flex max-lg:flex-col max-lg:items-stretch max-lg:gap-4 max-lg:rounded-t-2xl max-lg:bg-white max-lg:dark:bg-gray-900 max-lg:px-4 max-lg:shadow-[0_-10px_40px_rgba(0,0,0,0.35)]',
  },
};

interface SheetProps {
  /** Its heading as a sheet, and its name for screen readers. */
  title: string;
  open: boolean;
  onClose: () => void;
  below: keyof typeof BELOW;
  /** The button that opened it gets the focus back. */
  openerRef: RefObject<HTMLElement | null>;
  /** How it looks as a part of the page: classes for wide screens only (`lg:w-64`). */
  className: string;
  /** Buttons that stay at the bottom of the sheet. */
  footer?: ReactNode;
  children: ReactNode;
}

export default function Sheet({ title, open, onClose, below, openerRef, className, footer, children }: SheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const { wide: wideQuery, sheetOnly, closed, open: opened } = BELOW[below];

  useEffect(() => {
    if (!open) return;
    const opener = openerRef.current;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // The sheet is on top: Esc closes it, not the concert drawer.
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !sheetRef.current) return;
      // A modal sheet: Tab cycles inside it, never into the page behind.
      const items = Array.from(
        sheetRef.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')
      ).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const inside = sheetRef.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    // Capture: runs before the drawer's own Esc handler.
    document.addEventListener('keydown', onKey, true);
    // On a wide screen there is no sheet: widening the window closes it.
    const wide = window.matchMedia(wideQuery);
    const onWide = () => wide.matches && onCloseRef.current();
    wide.addEventListener('change', onWide);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      wide.removeEventListener('change', onWide);
      // However it closed. On a wide screen the button is hidden and takes no focus.
      requestAnimationFrame(() => opener?.focus());
    };
  }, [open, wideQuery, openerRef]);

  return (
    <>
      {open && <div className={`${sheetOnly} fixed inset-0 z-[55] bg-black/40`} onClick={onClose} aria-hidden="true" />}
      <div
        ref={sheetRef}
        role={open ? 'dialog' : 'group'}
        aria-modal={open ? true : undefined}
        aria-label={title}
        className={`${open ? opened : closed} ${className}`}
      >
        <div className={`${sheetOnly} sticky top-0 z-10 -mx-4 flex items-center justify-between bg-white px-4 pt-4 dark:bg-gray-900`}>
          <b className="text-lg">{title}</b>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={`Close ${title.toLowerCase()}`}
            className="w-11 h-11 grid place-items-center rounded-lg bg-gray-100 dark:bg-gray-800"
          >
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>

        {children}

        {footer && (
          <div className={`${sheetOnly} sticky bottom-0 flex gap-2.5 bg-white dark:bg-gray-900 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-gray-200 dark:border-gray-700`}>
            {footer}
          </div>
        )}
      </div>
    </>
  );
}

/** The two buttons under a sheet's filters: take them back, or see what they leave. */
export function FilterSheetButtons({ onReset, onShow, children }: { onReset: () => void; onShow: () => void; children: ReactNode }) {
  return (
    <>
      <button type="button" onClick={onReset} className="min-h-11 px-4 rounded-lg border border-gray-200 dark:border-gray-700 font-semibold">
        Reset
      </button>
      <button type="button" onClick={onShow} className="flex-1 min-h-11 px-4 rounded-lg bg-red-700 text-white dark:bg-red-400 dark:text-gray-950 font-semibold">
        {children}
      </button>
    </>
  );
}

/** Opens a sheet that is there below 1024 px (`below="lg"`). */
export const SheetButton = forwardRef<HTMLButtonElement, { open: boolean; onOpen: () => void; className?: string; children: ReactNode }>(
  function SheetButton({ open, onOpen, className = '', children }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        onClick={onOpen}
        aria-expanded={open}
        className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-3.5 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 dark:border-gray-600 dark:bg-gray-900 lg:hidden ${className}`}
      >
        {children}
      </button>
    );
  }
);
