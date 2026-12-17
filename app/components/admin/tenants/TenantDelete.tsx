import { useEffect, useRef, useState } from "react";
import { Form, useNavigation, useSubmit } from "react-router";

import { useT } from "../../../i18n/use-t";
import type {
  TenantListItem,
  TenantsActionResult,
} from "../../../lib/server/admin-tenants";
import { Feedback, Field } from "../gallery-edit/ui";
import { CLIENT_BTN, CLIENT_INPUT } from "../clients/ui";

/**
 * Delete a studio: type its subdomain, then the page posts one bounded step
 * after another (with scripts, automatically) until the server says it is done.
 * The typed subdomain and the progress so far travel with every step; nothing
 * is kept on the server between steps, so a closed tab just resumes by
 * submitting again. The owner's own studio has no delete.
 */
/** Answers without progress after which the page stops posting steps. */
const NO_PROGRESS_MAX = 2;

export function TenantDelete({
  tenant,
  actionData,
}: {
  tenant: TenantListItem;
  actionData: TenantsActionResult | undefined;
}) {
  const t = useT();
  const submit = useSubmit();
  const nav = useNavigation();
  const formRef = useRef<HTMLFormElement>(null);
  const own = actionData?.intent === "delete" ? actionData : undefined;
  const del = own?.del;
  const idle = nav.state === "idle";
  // Two answers in a row that removed nothing: stop posting by itself.
  const last = useRef({ key: "", streak: 0 });
  const [halted, setHalted] = useState(false);
  const running = !!own?.ok && !!del && !del.done && !halted;

  useEffect(() => {
    if (!own?.ok || !del || del.done || !idle || !formRef.current) return;
    const key = `${del.totals.rows}:${del.totals.objects}`;
    last.current.streak =
      key === last.current.key ? last.current.streak + 1 : 0;
    last.current.key = key;
    if (last.current.streak >= NO_PROGRESS_MAX) {
      setHalted(true);
      return;
    }
    const confirm = formRef.current.elements.namedItem("confirm");
    if (!(confirm instanceof HTMLInputElement)) return;
    void submit(
      {
        intent: "delete",
        id: tenant.id,
        confirm: confirm.value,
        totals: JSON.stringify(del.totals),
      },
      { method: "post" },
    );
  }, [actionData]); // eslint-disable-line react-hooks/exhaustive-deps

  if (tenant.owner)
    return (
      <p className="text-small text-grey-600">
        {t("admin.tenants.delete.ownerNote")}
      </p>
    );
  return (
    <Form ref={formRef} method="post" className="flex flex-col gap-3">
      <input type="hidden" name="intent" value="delete" />
      <input type="hidden" name="id" value={tenant.id} />
      {del && (
        <input type="hidden" name="totals" value={JSON.stringify(del.totals)} />
      )}
      <h3 className="text-micro text-grey-700 uppercase">
        {t("admin.tenants.delete.title")}
      </h3>
      <p className="text-small text-grey-600">
        {t("admin.tenants.delete.warn")}
      </p>
      <Field
        label={t("admin.tenants.delete.confirm", {
          subdomain: tenant.subdomain,
        })}
        error={own?.fieldErrors?.confirm}
      >
        {(p) => (
          <input
            {...p}
            name="confirm"
            required
            maxLength={64}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-compact
            className={CLIENT_INPUT}
          />
        )}
      </Field>
      {halted && (
        <p role="alert" className="text-small text-ink font-medium">
          {t("admin.tenants.delete.noProgress")}
        </p>
      )}
      {del && (running || !own?.ok) && (
        <p role="status" className="text-small text-grey-700">
          {t("admin.tenants.delete.progress", { ...del.totals })}
        </p>
      )}
      <div>
        <button
          type="submit"
          data-compact
          disabled={!idle || running}
          aria-busy={running || undefined}
          className={CLIENT_BTN}
        >
          {running
            ? t("admin.tenants.delete.pending")
            : del
              ? t("admin.tenants.delete.continue")
              : t("admin.tenants.delete.button")}
        </button>
      </div>
      <Feedback data={own && !own.ok ? own : undefined} intent="delete" />
    </Form>
  );
}
