import { useEffect, type RefObject } from "react";

import { trapTab } from "./focus-trap";

/** Elements that use the arrow keys themselves. */
const OWN_ARROWS =
  'select, input, textarea, [role="slider"], [contenteditable]';

/** Elements that use Space themselves. */
const OWN_SPACE =
  'button, a, input, select, textarea, summary, [role="slider"], [contenteditable]';

/** Escape, arrows and the Tab trap, on the document while the lightbox is open. */
export function useLightboxKeys(
  dialogRef: RefObject<HTMLElement | null>,
  close: () => void,
  prev: () => void,
  next: () => void,
  /** Space, only while the slideshow is on (otherwise Space keeps its usual job). */
  onSpace?: () => void,
  /** The Close button: it has the focus on open, so Space there still pauses. */
  closeRef?: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A sheet/modal opened above the lightbox owns the keyboard.
      const other =
        (e.target as Element | null)?.closest?.('[role="dialog"]') ??
        document.activeElement?.closest?.('[role="dialog"]');
      if (other && other !== dialogRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        // A focused select / field / slider uses the arrows itself.
        if ((e.target as Element | null)?.closest?.(OWN_ARROWS)) return;
        if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
        if (e.key === "ArrowLeft") prev();
        else next();
      } else if (e.key === " " && onSpace) {
        // A focused button / select / slider keeps its own Space.
        if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
        const target = e.target as Element | null;
        // The Close button has the focus on open: Space there pauses (and its
        // click on key release is cancelled below).
        const onClose = !!target && target === closeRef?.current;
        if (!onClose && target?.closest?.(OWN_SPACE)) return;
        e.preventDefault();
        if (!e.repeat) onSpace();
      } else if (e.key === "Tab") {
        trapTab(e, dialogRef.current);
      }
    };
    // A button clicks on the release of Space: not the Close button's click.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && onSpace && e.target === closeRef?.current)
        e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, [dialogRef, close, prev, next, onSpace, closeRef]);
}
