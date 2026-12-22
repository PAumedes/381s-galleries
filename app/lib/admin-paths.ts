/**
 * Admin addresses of one gallery or client, by slug (the only builders of
 * these URLs; old id addresses redirect to them).
 */
export const adminGalleryPath = (slug: string, sub?: string) =>
  `/admin/galleries/${encodeURIComponent(slug)}${sub ? `/${sub}` : ""}`;

export const adminClientPath = (slug: string) =>
  `/admin/clients/${encodeURIComponent(slug)}`;
