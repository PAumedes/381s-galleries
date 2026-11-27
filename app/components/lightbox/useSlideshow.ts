import { useCallback, useEffect, useRef, useState } from "react";

import type { GalleryPhoto } from "../types";
import {
  DEFAULT_SLIDESHOW_SECONDS,
  firstShowable,
  nextShowable,
  type SlideshowSeconds,
} from "./slideshow-math";
import { useZoomed } from "./useZoomed";

type Input = {
  /** The gallery has the option on (`gallery.slideshow`). */
  enabled: boolean;
  /** Opened from the page's Slideshow button: play at once. */
  autoStart: boolean;
  photos: readonly GalleryPhoto[];
  index: number;
  onIndexChange: (index: number) => void;
  /** True while the exit animation runs: nothing may move the photo then. */
  blocked?: { readonly current: boolean };
};

/** Marks the slideshow's own controls: pressing them must not count as "the visitor took over". */
export const SLIDESHOW_CONTROLS_ATTR = "data-slideshow-controls";

/**
 * The slideshow state machine (T6.60): `active` (the mode) and `playing`
 * (the timer). Playing advances to the next photo WITH an image after
 * `seconds`, looping; it pauses (never resumes by itself) when the visitor
 * presses the photo, pinch-zooms or the tab is hidden. The countdown restarts
 * on every slide, whoever changed it. Never announces slides: the view only
 * speaks `announcement`.
 */
export function useSlideshow({
  enabled,
  autoStart,
  photos,
  index,
  onIndexChange,
  blocked,
}: Input) {
  const latest = useRef({ photos, index, onIndexChange, blocked });
  useEffect(() => {
    latest.current = { photos, index, onIndexChange, blocked };
  });
  const canStart = enabled && firstShowable(photos, index) !== null;
  const [active, setActive] = useState(enabled && autoStart && canStart);
  const [playing, setPlaying] = useState(active);
  const [seconds, setSeconds] = useState<SlideshowSeconds>(
    DEFAULT_SLIDESHOW_SECONDS,
  );

  const go = useCallback((target: number | null) => {
    const l = latest.current;
    if (target !== null && !l.blocked?.current) l.onIndexChange(target);
  }, []);
  const step = useCallback(
    (dir: 1 | -1) => {
      const l = latest.current;
      go(nextShowable(l.photos, l.index, dir));
    },
    [go],
  );
  const start = useCallback(() => {
    const l = latest.current;
    const first = firstShowable(l.photos, l.index);
    if (first === null) return;
    if (first !== l.index) go(first);
    setActive(true);
    setPlaying(true);
  }, [go]);
  const stop = useCallback(() => {
    setActive(false);
    setPlaying(false);
  }, []);
  const pause = useCallback(() => setPlaying(false), []);
  const toggle = useCallback(() => setPlaying((p) => !p), []);

  // Autostart from the page button lands on a photo with an image.
  useEffect(() => {
    if (!active) return;
    const first = firstShowable(latest.current.photos, latest.current.index);
    if (first !== null && first !== latest.current.index) go(first);
    // Only the opening: later moves are the slideshow's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The countdown of the photo on screen; a new photo or interval restarts it.
  useEffect(() => {
    if (!active || !playing) return;
    const id = setTimeout(() => step(1), seconds * 1000);
    return () => clearTimeout(id);
  }, [active, playing, index, seconds, step]);

  // A hidden tab pauses and stays paused when it comes back.
  useEffect(() => {
    if (!active) return;
    const onVisibility = () => {
      if (document.hidden) setPlaying(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [active]);

  const zoomed = useZoomed();
  // Zooming in pauses (adjusted while rendering: no effect, no extra render).
  const [seenZoom, setSeenZoom] = useState(zoomed);
  if (zoomed !== seenZoom) {
    setSeenZoom(zoomed);
    if (zoomed) setPlaying(false);
  }

  /** A press anywhere but the slideshow's own controls (photo, swipe start, side arrows, top bar) pauses. */
  const pauseOnPress = useCallback(
    (e: { target: EventTarget | null }) => {
      const target = e.target as Element | null;
      if (target?.closest?.(`[${SLIDESHOW_CONTROLS_ATTR}]`)) return;
      pause();
    },
    [pause],
  );

  const upcoming = active
    ? photos[nextShowable(photos, index, 1) ?? -1]
    : undefined;

  return {
    canStart,
    active,
    playing,
    seconds,
    setSeconds,
    start,
    stop,
    toggle: active ? toggle : undefined,
    step,
    pauseOnPress,
    /** The photo the timer will show next (to preload), or undefined. */
    upcoming,
    /** Another photo with an image exists, so stepping has somewhere to go. */
    canStep: active && nextShowable(photos, index, 1) !== null,
    announcement: active ? (playing ? "playing" : "paused") : null,
  } as const;
}
