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

// Browsers cache favicons for long: raise this when the platform's art changes.
const PLATFORM_ICON_VERSION = 2;
const versioned = (file: string) => `${file}?v=${PLATFORM_ICON_VERSION}`;

/** What the apex head links; `PLATFORM_ICONS` are the files themselves. */
export const PLATFORM_ICON_LINKS: IconSet = {
  svg: versioned(PLATFORM_ICONS.svg),
  ico: versioned(PLATFORM_ICONS.ico),
  touch: versioned(PLATFORM_ICONS.touch),
};
