import { useEffect } from "react";

/**
 * Keeps the screen awake while `on` (the slideshow is playing). Best effort:
 * no Screen Wake Lock API, a refusal or a failed release are all ignored. The
 * lock is released as soon as `on` turns false or the component unmounts.
 */
export function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || typeof navigator === "undefined" || !navigator.wakeLock) return;
    let live = true;
    let sentinel: WakeLockSentinel | undefined;
    const release = (s: WakeLockSentinel) => {
      try {
        void Promise.resolve(s.release()).catch(() => {});
      } catch {
        // already released
      }
    };
    navigator.wakeLock
      .request("screen")
      .then((s) => (live ? (sentinel = s) : release(s)))
      .catch(() => {});
    return () => {
      live = false;
      if (sentinel) release(sentinel);
    };
  }, [on]);
}
