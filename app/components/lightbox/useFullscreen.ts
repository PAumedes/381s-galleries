import { useCallback, useEffect, useState, type RefObject } from "react";

const supported = () =>
  typeof document !== "undefined" && document.fullscreenEnabled === true;

/**
 * Optional full screen for the lightbox dialog (slideshow). Only offered where
 * the browser says it can (not on iPhone Safari). While `active` is false the
 * dialog is never left in full screen, and neither after it unmounts.
 */
export function useFullscreen(
  dialogRef: RefObject<HTMLElement | null>,
  active: boolean,
) {
  const [full, setFull] = useState(false);
  const isOurs = useCallback(
    () =>
      !!dialogRef.current && document.fullscreenElement === dialogRef.current,
    [dialogRef],
  );
  const leave = useCallback(() => {
    if (isOurs())
      void Promise.resolve(document.exitFullscreen?.()).catch(() => {});
  }, [isOurs]);
  const toggle = useCallback(() => {
    if (isOurs()) return leave();
    void Promise.resolve(dialogRef.current?.requestFullscreen?.()).catch(
      () => {},
    );
  }, [dialogRef, isOurs, leave]);

  useEffect(() => {
    const sync = () => setFull(isOurs());
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [isOurs]);
  useEffect(() => {
    if (!active) leave();
  }, [active, leave]);
  useEffect(() => leave, [leave]);

  return { available: supported(), full, toggle, leave };
}
