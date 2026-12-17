import { useNavigation } from "react-router";

import { CLIENT_BTN, CLIENT_BTN_PRIMARY } from "../clients/ui";

/**
 * Submit button of the tenant forms. Every submit is disabled while any form
 * is being sent (no double post); only the pressed one shows its pending text
 * (matched by intent and, for the per-tenant forms, by the posted tenant id).
 */
export function TenantSubmit({
  intent,
  tenantId,
  label,
  pendingLabel,
  primary = true,
  label2,
}: {
  intent: string;
  tenantId?: string;
  label: string;
  pendingLabel: string;
  primary?: boolean;
  /** Accessible name when the visible label is short ("Remove" of one row). */
  label2?: string;
}) {
  const nav = useNavigation();
  const sending = nav.state !== "idle" && nav.formData !== undefined;
  const mine =
    sending &&
    nav.formData?.get("intent") === intent &&
    (tenantId === undefined || nav.formData?.get("id") === tenantId);
  return (
    <button
      type="submit"
      data-compact
      disabled={sending}
      aria-busy={mine || undefined}
      aria-label={label2}
      className={primary ? CLIENT_BTN_PRIMARY : CLIENT_BTN}
    >
      {mine ? pendingLabel : label}
    </button>
  );
}
