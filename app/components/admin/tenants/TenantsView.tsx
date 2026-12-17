import { Form } from "react-router";

import { useT } from "../../../i18n/use-t";
import type {
  TenantListItem,
  TenantsActionResult,
} from "../../../lib/server/admin-tenants";
import { Feedback, Field } from "../gallery-edit/ui";
import { CLIENT_INPUT } from "../clients/ui";
import { TenantCard } from "./TenantCard";
import { TenantSubmit } from "./TenantSubmit";

export interface TenantsViewData {
  tenants: TenantListItem[];
  baseDomain: string | null;
}

function CreateForm({
  baseDomain,
  data,
}: {
  baseDomain: string | null;
  data: TenantsActionResult | undefined;
}) {
  const t = useT();
  const own = data?.intent === "create" ? data : undefined;
  const errs = own?.fieldErrors;
  return (
    <Form
      method="post"
      className="border-grey-200 flex flex-col gap-3 border p-4"
    >
      <input type="hidden" name="intent" value="create" />
      <h2 className="text-micro text-grey-700 uppercase">
        {t("admin.tenants.create.title")}
      </h2>
      <div className="flex flex-col gap-3 md:grid md:grid-cols-2">
        <Field label={t("admin.tenants.create.name")} error={errs?.name}>
          {(p) => (
            <input
              {...p}
              name="name"
              required
              maxLength={60}
              autoComplete="off"
              data-compact
              className={CLIENT_INPUT}
            />
          )}
        </Field>
        <Field
          label={t("admin.tenants.create.subdomain")}
          error={errs?.subdomain}
          hint={t("admin.tenants.create.subdomainHint", {
            example: `acme.${baseDomain ?? "…"}`,
          })}
        >
          {(p) => (
            <input
              {...p}
              name="subdomain"
              required
              maxLength={32}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-compact
              className={CLIENT_INPUT}
            />
          )}
        </Field>
      </div>
      <div>
        <TenantSubmit
          intent="create"
          label={t("admin.tenants.create.button")}
          pendingLabel={t("admin.tenants.create.pending")}
        />
      </div>
      <Feedback data={own} intent="create" />
    </Form>
  );
}

/** The finished delete: the card is gone by then, so this banner is page level. */
function DeleteDone({ data }: { data: TenantsActionResult | undefined }) {
  const t = useT();
  if (data?.intent !== "delete" || !data.ok || !data.del?.done) return null;
  return (
    <p role="status" className="border-ink border p-3 text-small">
      {t("admin.tenants.delete.done", { ...data.del.totals })}
    </p>
  );
}

/** `/admin/tenants`: the platform owner's list of studios and their forms. */
export function TenantsView({
  data,
  actionData,
}: {
  data: TenantsViewData;
  actionData: TenantsActionResult | undefined;
}) {
  const t = useT();
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title text-ink">{t("admin.tenants.title")}</h1>
      <p className="text-small text-grey-600">{t("admin.tenants.intro")}</p>
      <CreateForm baseDomain={data.baseDomain} data={actionData} />
      <DeleteDone data={actionData} />
      {data.tenants.length === 0 ? (
        <p className="text-small text-grey-600">{t("admin.tenants.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {data.tenants.map((tenant) => (
            <TenantCard
              key={tenant.id}
              tenant={tenant}
              actionData={
                actionData?.tenantId === tenant.id ? actionData : undefined
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
