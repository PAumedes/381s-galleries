import { Link } from "react-router";

import { useT } from "../../../i18n/use-t";
import type { GalleryMode } from "../../../lib/constants";
import type { ClientActionResult } from "../../../lib/server/admin-clients";
import { adminGalleryPath } from "../../../lib/admin-paths";
import { galleryPath } from "../../../lib/gallery-path";
import { RowIdProvider } from "../RowId";
import { StatusPill } from "../GalleryListParts";
import { Section } from "../gallery-edit/ui";
import { ApplyDefaultsForm, DeleteClientForm } from "./ClientActions";
import { ClientDetailsForm } from "./ClientDetailsForm";
import { ClientLogoSection } from "./ClientLogoSection";
import { ClientPinSection } from "./ClientPinSection";
import { WRAP } from "./ui";

export interface ClientEditItem {
  id: string;
  name: string;
  slug: string;
  pageEnabled: boolean;
  defaultMode: GalleryMode;
  defaultShowOnHome: boolean;
  /** A client PIN is set (the hash never reaches the browser). */
  hasPin: boolean;
  /** The readable PIN; null when there is none to show. */
  pin: string | null;
  /** Version token of the client's logo; null/absent = none (T6.61). */
  logoV?: string | null;
}

export interface ClientAlbumItem {
  id: string;
  title: string;
  slug: string;
  status: "draft" | "published" | "archived";
  mode: GalleryMode;
}

function Albums({
  albums,
  clientSlug,
}: {
  albums: ClientAlbumItem[];
  clientSlug: string;
}) {
  const t = useT();
  if (albums.length === 0)
    return (
      <p className="text-body text-grey-600">
        {t("admin.clients.albumsEmpty")}
      </p>
    );
  return (
    <ul className="flex flex-col gap-2">
      {albums.map((a) => (
        <li key={a.id}>
          <Link
            to={adminGalleryPath(a.slug)}
            className="border-grey-200 hover:bg-grey-50 flex min-h-12 flex-wrap items-center justify-between gap-2 border px-3 py-2"
          >
            <span className={`${WRAP} flex flex-col`}>
              <span className="font-medium">{a.title}</span>
              <span className="text-small text-grey-600">
                {galleryPath(a.slug, clientSlug)}
              </span>
            </span>
            <StatusPill status={a.status} proofing={a.mode === "proofing"} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** What `/<client>` shows right now (computed by the edit loader). */
export interface ClientPageStatus {
  visible: number;
  /** More listable albums than the page cap: show "N+". */
  capped?: true;
  reason: "disabled" | "none" | null;
}

function PublicPageStatus({
  slug,
  status,
}: {
  slug: string;
  status: ClientPageStatus;
}) {
  const t = useT();
  return (
    <div
      data-testid="client-page-status"
      className={`${WRAP} text-small border-grey-200 flex flex-col gap-1 border p-3`}
    >
      <span className="font-medium">
        {t("admin.clients.status.address", { path: `/${slug}` })}
      </span>
      <span className="text-grey-700">
        {status.reason === "disabled"
          ? t("admin.clients.status.disabled")
          : status.reason === "none"
            ? t("admin.clients.status.none")
            : status.capped
              ? t("admin.clients.status.cappedAt", { count: status.visible })
              : t("admin.clients.status.visible", { count: status.visible })}
      </span>
    </div>
  );
}

export function ClientEditView({
  client,
  albums,
  publicPage,
  actionData,
}: {
  client: ClientEditItem;
  albums: ClientAlbumItem[];
  publicPage: ClientPageStatus;
  actionData: ClientActionResult | undefined;
}) {
  const t = useT();
  return (
    <RowIdProvider value={client.id}>
      <div className="flex max-w-3xl flex-col gap-6">
        <Link
          to="/admin/clients"
          className="text-small flex min-h-12 items-center underline md:min-h-0"
        >
          {t("admin.clients.back")}
        </Link>
        <h1 className={`${WRAP} text-title text-ink`}>{client.name}</h1>
        <PublicPageStatus slug={client.slug} status={publicPage} />
        <Section title={t("admin.clients.section.details")} help="clients-page">
          <ClientDetailsForm client={client} data={actionData} />
        </Section>
        <ClientLogoSection
          slug={client.slug}
          logoV={client.logoV ?? null}
          hasPin={client.hasPin}
          data={actionData}
        />
        <ClientPinSection
          hasPin={client.hasPin}
          pin={client.pin}
          data={actionData}
        />
        <Section
          title={t("admin.clients.section.apply")}
          help="clients-defaults"
        >
          <ApplyDefaultsForm data={actionData} />
        </Section>
        <Section title={t("admin.clients.section.albums")}>
          <Albums albums={albums} clientSlug={client.slug} />
        </Section>
        <Section
          title={t("admin.clients.section.danger")}
          help="clients-delete"
        >
          <DeleteClientForm
            slug={client.slug}
            hasPin={client.hasPin}
            data={actionData}
          />
        </Section>
      </div>
    </RowIdProvider>
  );
}
