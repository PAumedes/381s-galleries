import { Form } from "react-router";

import { useT } from "../../../i18n/use-t";
import { clientLogoPath } from "../../../lib/client-logo-url";
import type { ClientActionResult } from "../../../lib/server/admin-clients";
import { Feedback, Field, Section } from "../gallery-edit/ui";
import { SubmitButton } from "./SubmitButton";
import { CLIENT_INPUT, WRAP } from "./ui";
import { RowIdField } from "../RowId";

const LOGO_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";
const BTN = "w-full sm:w-auto";

/**
 * The client's one logo (T6.61): upload, replace, remove. The preview is the
 * public URL (white backing: the logo is meant for light backgrounds), so there
 * is none with a client PIN: that URL only answers unlocked visitors. The
 * file's type is decided by the server from its bytes, never by this form.
 */
export function ClientLogoSection({
  slug,
  logoV,
  hasPin,
  data,
}: {
  slug: string;
  /** Version token of the stored logo, null = none. */
  logoV: string | null;
  hasPin: boolean;
  data: ClientActionResult | undefined;
}) {
  const t = useT();
  const set = data?.intent === "logoSet" ? data : undefined;
  const removed = data?.intent === "logoRemove" ? data : undefined;
  return (
    <Section title={t("admin.clients.section.logo")} help="clients-logo">
      <p className={`${WRAP} text-body`}>
        {logoV ? t("admin.clients.logo.active") : t("admin.clients.logo.none")}
      </p>
      {logoV && !hasPin && (
        <div className="border-grey-300 flex h-28 items-center justify-center border bg-white p-3">
          <img
            src={clientLogoPath(slug, logoV)}
            alt={t("admin.clients.logo.previewAlt")}
            className="max-h-full max-w-full object-contain"
            draggable={false}
          />
        </div>
      )}
      <p className="text-small text-grey-600">{t("admin.clients.logo.hint")}</p>
      {hasPin && (
        <p className="text-small text-grey-600">
          {t("admin.clients.logo.pinNote")}
        </p>
      )}
      <Form
        method="post"
        encType="multipart/form-data"
        className="flex flex-col gap-3"
      >
        <RowIdField />
        <input type="hidden" name="intent" value="logoSet" />
        <Field label={t("admin.clients.logo.file")}>
          {(p) => (
            <input
              {...p}
              type="file"
              name="file"
              required
              accept={LOGO_ACCEPT}
              data-compact
              className={CLIENT_INPUT}
            />
          )}
        </Field>
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
          <SubmitButton
            intent="logoSet"
            className={BTN}
            label={
              logoV
                ? t("admin.clients.logo.replace")
                : t("admin.clients.logo.upload")
            }
            pendingLabel={t("admin.clients.logo.pending")}
          />
        </div>
      </Form>
      {logoV && (
        <Form
          method="post"
          onSubmit={(ev) => {
            if (!window.confirm(t("admin.clients.logo.removeConfirm")))
              ev.preventDefault();
          }}
        >
          <RowIdField />
          <input type="hidden" name="intent" value="logoRemove" />
          <SubmitButton
            intent="logoRemove"
            primary={false}
            className={BTN}
            label={t("admin.clients.logo.remove")}
            pendingLabel={t("admin.clients.logo.removePending")}
          />
        </Form>
      )}
      <Feedback data={set} intent="logoSet" />
      <Feedback data={removed} intent="logoRemove" />
    </Section>
  );
}
