import { useCallback, useMemo, useState } from "react";

import { enabledSizes } from "../DownloadMenu";
import { firstShowable } from "../lightbox/slideshow-math";
import { useApprovals } from "../use-approvals";
import { useFavorites } from "../use-favorites";
import { useToast } from "../use-gallery-chrome";
import type { GalleryPhoto, OpenGallery } from "../types";
import { ALL, FAV, defaultTab } from "./tabs";

export type Sheet = { kind: "single"; id: string } | { kind: "bulk" } | null;

/**
 * State of the public gallery page: selected tab, open photo, download
 * sheet, favourites and the photos visible under the current tab.
 */
export function useGalleryView(
  gallery: OpenGallery,
  photos: readonly GalleryPhoto[],
  preview: boolean,
) {
  const [active, setActive] = useState<string>(defaultTab(gallery));
  const [open, setOpenAt] = useState<number | null>(null);
  // The Slideshow button opens the lightbox playing; a tile never does.
  const [autoStart, setAutoStart] = useState(false);
  const setOpen = useCallback((i: number | null) => {
    setAutoStart(false);
    setOpenAt(i);
  }, []);
  // One toast slot: a newer message replaces the current one.
  const { toast, showToast } = useToast();
  const [sheet, setSheet] = useState<Sheet>(null);
  const favs = useFavorites(
    gallery.slug,
    gallery.requireEmail,
    () => showToast("favorites.error"),
    preview,
  );
  const approvals = useApprovals({
    slug: gallery.slug,
    enabled: gallery.approvals === true,
    offline: preview,
    ensure: favs.ensure,
    loaded: favs.serverApprovals,
    onError: showToast,
  });
  const favCount = useMemo(
    () => photos.filter((p) => favs.ids.has(p.id)).length,
    [photos, favs.ids],
  );
  const isFavorite = useCallback((id: string) => favs.ids.has(id), [favs.ids]);
  const visible = useMemo(
    () =>
      active === ALL
        ? photos
        : active === FAV
          ? photos.filter((p) => favs.ids.has(p.id))
          : photos.filter((p) => p.set === active),
    [photos, active, favs.ids],
  );
  const firstPlayable = gallery.slideshow ? firstShowable(visible, 0) : null;
  const startSlideshow =
    firstPlayable === null
      ? undefined
      : () => {
          setAutoStart(true);
          setOpenAt(firstPlayable);
        };
  const proofing = gallery.mode === "proofing";
  // Proofing never offers downloads, whatever the payload's allow_* say.
  const canDownload = !preview && !proofing && enabledSizes(gallery).length > 0;
  const select = (key: string) => {
    setActive(key);
    setOpen(null);
  };
  return {
    active,
    select,
    open,
    setOpen,
    /** Header button handler (T6.60); undefined when the option is off or nothing visible has an image. */
    startSlideshow,
    autoStart,
    toast,
    showToast,
    sheet,
    setSheet,
    favs,
    approvals,
    favCount,
    isFavorite,
    visible,
    proofing,
    canDownload,
    openSingle: canDownload
      ? (id: string) => setSheet({ kind: "single", id })
      : undefined,
  };
}
