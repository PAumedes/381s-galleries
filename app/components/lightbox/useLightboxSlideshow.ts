import { useCallback, type RefObject } from "react";

import type { LightboxProps } from "./types";
import { useFullscreen } from "./useFullscreen";
import type { useLightboxNav } from "./useLightboxNav";
import { useSlideshow } from "./useSlideshow";
import { useWakeLock } from "./useWakeLock";

/**
 * The slideshow (T6.60) wired into the lightbox: the state machine, full
 * screen and wake lock, plus the navigation the rest of the lightbox must use
 * (while it plays, previous / next skip placeholder cards and loop).
 */
export function useLightboxSlideshow(
  { photos, index, onIndexChange, slideshow }: LightboxProps,
  dialogRef: RefObject<HTMLElement | null>,
  closing: { readonly current: boolean },
  nav: ReturnType<typeof useLightboxNav>,
) {
  const show = useSlideshow({
    enabled: !!slideshow,
    autoStart: !!slideshow?.autoStart,
    photos,
    index,
    onIndexChange,
    blocked: closing,
  });
  const fullscreen = useFullscreen(dialogRef, show.active);
  useWakeLock(show.active && show.playing);
  const { active, step } = show;
  const { prev: navPrev, next: navNext } = nav;
  const prev = useCallback(
    () => (active ? step(-1) : navPrev()),
    [active, step, navPrev],
  );
  const next = useCallback(
    () => (active ? step(1) : navNext()),
    [active, step, navNext],
  );
  return {
    show,
    fullscreen,
    prev,
    next,
    hasPrev: active ? show.canStep : nav.hasPrev,
    hasNext: active ? show.canStep : nav.hasNext,
  };
}
