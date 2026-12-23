import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("privacy", "routes/privacy.tsx"),
  route("privacidad", "routes/privacidad.tsx"),
  route("admin/google/connect", "routes/admin.google.connect.tsx"),
  route("admin/google/callback", "routes/admin.google.callback.tsx"),
  route(
    "admin/img/:photoId/:variant",
    "routes/admin.img.$photoId.$variant.tsx",
  ),
  // Outside the admin layout: the print card must not carry the shell.
  route("admin/galleries/:slug/card", "routes/admin.g.$id.card.tsx"),
  // The admin-only preview of the client gallery: no shell either.
  route("admin/galleries/:slug/preview", "routes/admin.g.$id.preview.tsx"),
  // Resource routes (downloads): outside the layout too.
  route(
    "admin/galleries/:slug/activity.csv",
    "routes/admin.g.$id.activity-csv.tsx",
  ),
  route(
    "admin/galleries/:slug/favorites.txt",
    "routes/admin.g.$id.favorites-txt.tsx",
  ),
  // Old id addresses of the gallery pages redirect to the slug ones.
  route("admin/g/:id/*", "routes/admin.g.$id.legacy.tsx"),
  route("admin", "routes/admin.tsx", [
    index("routes/admin._index.tsx"),
    route("setup", "routes/admin.setup.tsx"),
    // T6.57 help for the studio owner
    route("ayuda", "routes/admin.ayuda.tsx"),
    // T6.58 first-steps wizard
    route("empezar", "routes/admin.empezar.tsx"),
    route("galleries/:slug", "routes/admin.g.$id.tsx"),
    route("galleries/:slug/activity", "routes/admin.g.$id.activity.tsx"),
    route("galleries/:slug/favorites", "routes/admin.g.$id.favorites.tsx"),
    // T6.40b clients admin
    route("clients", "routes/admin.clients.tsx"),
    route("clients/:slug", "routes/admin.clients.$id.tsx"),
    // T7.8 tenant manager (platform owner only)
    route("tenants", "routes/admin.tenants.tsx"),
  ]),
  route("img/:photoId/:variant", "routes/img.$photoId.$variant.tsx"),
  route("brand/logo/:variant", "routes/brand.logo.$variant.tsx"),
  route("brand/client-logo/:client", "routes/brand.client-logo.$client.tsx"),
  route("dl/:token", "routes/dl.$token.tsx"),
  route("api/admin/sync", "routes/api.admin.sync.tsx"),
  route("manifest.webmanifest", "routes/manifest.tsx"),
  route("api/g/:slug/manifest.webmanifest", "routes/api.g.$slug.manifest.tsx"),
  route("api/g/:slug/visitor", "routes/api.g.$slug.visitor.tsx"),
  route("api/g/:slug/favorites", "routes/api.g.$slug.favorites.tsx"),
  route("api/g/:slug/approvals", "routes/api.g.$slug.approvals.tsx"),
  route(
    "api/g/:slug/download-tokens",
    "routes/api.g.$slug.download-tokens.tsx",
  ),
  route("api/g/:slug/bulk", "routes/api.g.$slug.bulk.tsx"),
  // Dynamic routes last: every static route above outranks them, and the
  // two-segment one (T6.40d) outranks nothing static; `:slug` is the last resort.
  route(":client/:album", "routes/$client.$album.tsx"),
  route(":slug", "routes/$slug.tsx"),
] satisfies RouteConfig;
