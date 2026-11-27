import { useEffect, useRef } from "react";

import type { TFunction } from "../../i18n/t";
import { Close, Expand, Pause, Play, Shrink } from "../icons";
import { SLIDESHOW_SECONDS, type SlideshowSeconds } from "./slideshow-math";
import { BTN, ICON } from "./styles";
import { SLIDESHOW_CONTROLS_ATTR } from "./useSlideshow";

type Props = {
  t: TFunction;
  /** Visibility classes shared with the rest of the chrome. */
  chrome: string;
  active: boolean;
  playing: boolean;
  seconds: SlideshowSeconds;
  announcement: "playing" | "paused" | null;
  onToggle: () => void;
  onSeconds: (s: SlideshowSeconds) => void;
  onExit: () => void;
  fullscreen: { available: boolean; full: boolean; toggle: () => void };
};

const keepHere = (e: React.SyntheticEvent) => e.stopPropagation();

/**
 * The slideshow's bar under the top bar (play / pause, seconds per photo,
 * optional full screen, exit) and its live region. The region exists while the
 * option is on, so a screen reader hears "playing" / "paused" and never the
 * individual slides.
 */
export function SlideshowControls({
  t,
  chrome,
  active,
  playing,
  seconds,
  announcement,
  onToggle,
  onSeconds,
  onExit,
  fullscreen,
}: Props) {
  const playRef = useRef<HTMLButtonElement>(null);
  // Starting from the top-bar button unmounts it: focus moves to play / pause
  // instead of dropping to the page.
  useEffect(() => {
    if (!active) return;
    const now = document.activeElement;
    if (!now || now === document.body) playRef.current?.focus();
  }, [active]);
  return (
    <div className="pointer-events-none absolute inset-x-0 top-16 z-10 flex justify-center phone:top-20">
      <p role="status" data-testid="slideshow-live" className="sr-only">
        {announcement ? t(`slideshow.${announcement}`) : ""}
      </p>
      {active && (
        <div
          role="group"
          aria-label={t("slideshow.controls")}
          {...{ [SLIDESHOW_CONTROLS_ATTR]: "" }}
          className={`pointer-events-auto flex items-center bg-black/50 ${chrome}`}
          onPointerDown={keepHere}
          onPointerMove={keepHere}
          onPointerUp={keepHere}
          onPointerCancel={keepHere}
        >
          <button
            ref={playRef}
            type="button"
            className={BTN}
            aria-label={t(playing ? "slideshow.pause" : "slideshow.play")}
            onClick={onToggle}
          >
            {playing ? <Pause className={ICON} /> : <Play className={ICON} />}
          </button>
          <select
            aria-label={t("slideshow.interval")}
            value={seconds}
            className="text-micro min-h-11 cursor-pointer bg-transparent px-2 text-white/80 hover:text-white phone:min-h-14"
            onChange={(e) =>
              onSeconds(Number(e.target.value) as SlideshowSeconds)
            }
          >
            {SLIDESHOW_SECONDS.map((n) => (
              <option key={n} value={n} className="text-black">
                {t("slideshow.seconds", { n })}
              </option>
            ))}
          </select>
          {fullscreen.available && (
            <button
              type="button"
              className={BTN}
              aria-label={t(
                fullscreen.full
                  ? "slideshow.exitFullscreen"
                  : "slideshow.fullscreen",
              )}
              onClick={fullscreen.toggle}
            >
              {fullscreen.full ? (
                <Shrink className={ICON} />
              ) : (
                <Expand className={ICON} />
              )}
            </button>
          )}
          <button
            type="button"
            className={BTN}
            aria-label={t("slideshow.exit")}
            onClick={onExit}
          >
            <Close className={ICON} />
          </button>
        </div>
      )}
    </div>
  );
}
