import { Form } from "react-router";

import { useT } from "../../../i18n/use-t";
import type {
  TenantListItem,
  TenantsActionResult,
} from "../../../lib/server/admin-tenants";
import { Feedback, Field } from "../gallery-edit/ui";
import { CLIENT_INPUT, WRAP } from "../clients/ui";
import { TenantAdmins } from "./TenantAdmins";
import { TenantDelete } from "./TenantDelete";
import { TenantSubmit } from "./TenantSubmit";

function Stats({ tenant }: { tenant: TenantListItem }) {
  const t = useT();
  const yes = t(
    tenant.connected ? "admin.tenants.stat.yes" : "admin.tenants.stat.no",
  );
  return (
    <ul className="text-small text-grey-700 flex flex-col gap-1 md:flex-row md:flex-wrap md:gap-x-6">
      {tenant.host && (
        <li className={WRAP}>
          {t("admin.tenants.stat.host", { host: tenant.host })}
        </li>
      )}
      <li>
        {tenant.maxGalleries === null
          ? t("admin.tenants.stat.galleriesNoCap", { count: tenant.galleries })
          : t("admin.tenants.stat.galleries", {
              count: tenant.galleries,
              max: tenant.maxGalleries,
            })}
      </li>
      <li>{t("admin.tenants.stat.google", { state: yes })}</li>
      <li>{t("admin.tenants.stat.admins", { count: tenant.admins })}</li>
    </ul>
  );
}

function EditForm({
  tenant,
  actionData,
}: {
  tenant: TenantListItem;
  actionData: TenantsActionResult | undefined;
}) {
  const t = useT();
  const own = actionData?.intent === "save" ? actionData : undefined;
  const errs = own?.fieldErrors;
  return (
    <Form method="post" className="flex flex-col gap-3">
      <input type="hidden" name="intent" value="save" />
      <input type="hidden" name="id" value={tenant.id} />
      <h3 className="text-micro text-grey-700 uppercase">
        {t("admin.tenants.edit.title")}
      </h3>
      <div className="flex flex-col gap-3 md:grid md:grid-cols-2">
        <Field label={t("admin.tenants.field.name")} error={errs?.name}>
          {(p) => (
            <input
              {...p}
              name="name"
              required
              maxLength={60}
              defaultValue={tenant.name}
              autoComplete="off"
              data-compact
              className={CLIENT_INPUT}
            />
          )}
        </Field>
        <Field
          label={t("admin.tenants.field.subdomain")}
          error={errs?.subdomain}
          hint={t("admin.tenants.field.subdomainHint")}
        >
          {(p) => (
            <input
              {...p}
              name="subdomain"
              required
              maxLength={32}
              defaultValue={tenant.subdomain}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-compact
              className={CLIENT_INPUT}
            />
          )}
        </Field>
        <Field
          label={t("admin.tenants.field.customHost")}
          error={errs?.customHost}
          hint={t(
            tenant.owner
              ? "admin.tenants.field.customHostLocked"
              : "admin.tenants.field.customHostHint",
          )}
        >
          {(p) => (
            <input
              {...p}
              name="customHost"
              maxLength={253}
              defaultValue={tenant.customHost ?? ""}
              readOnly={tenant.owner}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-compact
              className={CLIENT_INPUT}
            />
          )}
        </Field>
        <Field
          label={t("admin.tenants.field.max")}
          error={errs?.maxGalleries}
          hint={t("admin.tenants.field.maxHint")}
        >
          {(p) => (
            <input
              {...p}
              name="maxGalleries"
              inputMode="numeric"
              maxLength={9}
              defaultValue={tenant.maxGalleries ?? ""}
              autoComplete="off"
              data-compact
              className={CLIENT_INPUT}
            />
          )}
        </Field>
      </div>
      <div>
        <TenantSubmit
          intent="save"
          tenantId={tenant.id}
          label={t("admin.tenants.save")}
          pendingLabel={t("admin.tenants.saving")}
        />
      </div>
      <Feedback data={own} intent="save" />
    </Form>
  );
}

/** One studio: its numbers, its details, its administrators and (unless it is the owner's own) its delete. */
export function TenantCard({
  tenant,
  actionData,
}: {
  tenant: TenantListItem;
  actionData: TenantsActionResult | undefined;
}) {
  const t = useT();
  return (
    <li
      data-tenant={tenant.subdomain}
      className="border-grey-200 flex flex-col gap-4 border p-4"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className={`text-ink font-medium ${WRAP}`}>{tenant.name}</h2>
        <span className={`text-small text-grey-600 ${WRAP}`}>
          {tenant.subdomain}
        </span>
        {tenant.owner && (
          <span className="text-micro border-ink border px-2 uppercase">
            {t("admin.tenants.owner")}
          </span>
        )}
      </div>
      <Stats tenant={tenant} />
      <EditForm tenant={tenant} actionData={actionData} />
      <TenantAdmins tenant={tenant} actionData={actionData} />
      <TenantDelete tenant={tenant} actionData={actionData} />
    </li>
  );
}
