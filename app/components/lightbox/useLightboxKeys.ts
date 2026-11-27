import { useEffect, type RefObject } from "react";

import { trapTab } from "./focus-trap";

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
        if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
        if (e.key === "ArrowLeft") prev();
        else next();
      } else if (e.key === " " && onSpace) {
        // A focused button / select / slider keeps its own Space.
        if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
        if ((e.target as Element | null)?.closest?.(OWN_SPACE)) return;
        e.preventDefault();
        onSpace();
      } else if (e.key === "Tab") {
        trapTab(e, dialogRef.current);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dialogRef, close, prev, next, onSpace]);
}
