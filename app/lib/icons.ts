/** The icon files a page links in its head. */
export type IconSet = { svg: string; ico: string; touch: string };

/** A studio's pages (and admin): the files forks replace in public/. */
export const STUDIO_ICONS: IconSet = {
  svg: "/favicon.svg",
  ico: "/favicon.ico",
  touch: "/apple-touch-icon.png",
};

/** The platform apex is no studio's: its own mark. */
export const PLATFORM_ICONS: IconSet = {
  svg: "/shots-icon.svg",
  ico: "/shots-icon.ico",
  touch: "/shots-icon-180.png",
};
