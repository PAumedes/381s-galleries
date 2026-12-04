/** Seconds each photo stays on screen: the visitor's choices (T6.60) and the default. */
export const SLIDESHOW_SECONDS = [3, 5, 8] as const;
export type SlideshowSeconds = (typeof SLIDESHOW_SECONDS)[number];
export const DEFAULT_SLIDESHOW_SECONDS: SlideshowSeconds = 5;

/** What the slideshow needs to know of a photo: placeholder cards (no image to show) are never played. */
type Playable = { readonly noPreview?: true };
const showable = (p: Playable | undefined) => !!p && !p.noPreview;

const clamp = (i: number, total: number) =>
  Math.min(Math.max(0, Math.trunc(i) || 0), total - 1);

/**
 * The next photo in `dir` from `from` that has an image, looping at the ends;
 * null when there is none other than `from` itself.
 */
export function nextShowable(
  photos: readonly Playable[],
  from: number,
  dir: 1 | -1,
): number | null {
  const total = photos.length;
  if (total === 0) return null;
  const start = clamp(from, total);
  for (let step = 1; step <= total; step++) {
    const i = (((start + dir * step) % total) + total) % total;
    if (i === start) return null;
    if (showable(photos[i])) return i;
  }
  return null;
}

/** `from` itself when it has an image, else the next one that does (looping); null when no photo has one. */
export function firstShowable(
  photos: readonly Playable[],
  from: number,
): number | null {
  if (photos.length === 0) return null;
  const start = clamp(from, photos.length);
  if (showable(photos[start])) return start;
  return nextShowable(photos, start, 1);
}
