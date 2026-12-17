import { Form } from "react-router";

import { useT } from "../../../i18n/use-t";
import type {
  TenantListItem,
  TenantsActionResult,
} from "../../../lib/server/admin-tenants";
import { Feedback, Field } from "../gallery-edit/ui";
import { CLIENT_INPUT } from "../clients/ui";
import { TenantSubmit } from "./TenantSubmit";

/**
 * Admin emails of one tenant: add (any address, folded on the server) and
 * remove. The list of emails is not sent to the page (only the count): the
 * owner removes by typing the address, so no address of a third party is
 * rendered for the list view.
 */
export function TenantAdmins({
  tenant,
  actionData,
}: {
  tenant: TenantListItem;
  actionData: TenantsActionResult | undefined;
}) {
  const t = useT();
  const add = actionData?.intent === "adminAdd" ? actionData : undefined;
  const remove = actionData?.intent === "adminRemove" ? actionData : undefined;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-micro text-grey-700 uppercase">
        {t("admin.tenants.admins.title")}
      </h3>
      {tenant.admins === 0 && !tenant.owner && (
        <p className="text-small text-grey-600">
          {t("admin.tenants.admins.none")}
        </p>
      )}
      {tenant.owner && (
        <p className="text-small text-grey-600">
          {t("admin.tenants.admins.ownerNote")}
        </p>
      )}
      <p className="text-small text-grey-600">
        {t("admin.tenants.admins.accessNote")}
      </p>
      {(["adminAdd", "adminRemove"] as const).map((intent) => {
        const own = intent === "adminAdd" ? add : remove;
        return (
          <Form
            key={intent}
            method="post"
            className="flex flex-col gap-2 md:flex-row md:items-end"
          >
            <input type="hidden" name="intent" value={intent} />
            <input type="hidden" name="id" value={tenant.id} />
            <Field
              label={t("admin.tenants.admins.email")}
              error={own?.fieldErrors?.email}
            >
              {(p) => (
                <input
                  {...p}
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  data-compact
                  className={CLIENT_INPUT}
                />
              )}
            </Field>
            <TenantSubmit
              intent={intent}
              tenantId={tenant.id}
              primary={intent === "adminAdd"}
              label={t(
                intent === "adminAdd"
                  ? "admin.tenants.admins.add"
                  : "admin.tenants.admins.remove",
              )}
              pendingLabel={t("admin.tenants.admins.adding")}
            />
            <Feedback data={own} intent={intent} />
          </Form>
        );
      })}
    </section>
  );
}
