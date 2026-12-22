import type { TFunction } from "../../../i18n/t";
import { TENANT_1_ID } from "../../constants";
import { str } from "../admin-galleries/actions/shared";
import { isTenantId } from "../r2-keys";
import { ownerHost } from "../public-url";
import { STUDIO_NAME_MAX, validStudioName } from "../tenant-brand";
import { parseBaseDomains } from "../tenant-host";
import { notFound } from "./result";
import {
  parseAdminEmail,
  parseCustomHost,
  parseMaxGalleries,
  parseSubdomain,
  type Parsed,
} from "./validate";

/** Field errors by form field name; empty = every field read was fine. */
export type FieldErrors = Record<string, string>;

function take<T>(
  errors: FieldErrors,
  field: string,
  parsed: Parsed<T>,
  message: (reason: string) => string,
): T | undefined {
  if (parsed.ok) return parsed.value;
  errors[field] = message(parsed.reason);
  return undefined;
}

export function nameField(
  form: FormData,
  t: TFunction,
  errors: FieldErrors,
): string | undefined {
  const v = validStudioName(str(form, "name"));
  if (v === null)
    errors.name = t("admin.tenants.msg.nameInvalid", { max: STUDIO_NAME_MAX });
  return v ?? undefined;
}

/**
 * A tenant subdomain. Another tenant than #1 may never take the label whose
 * `<label>.<base>` is the host of PUBLIC_ORIGIN (tenant #1's public address):
 * its links would land on a stranger. Tenant #1 itself may (and may leave it:
 * `canonicalOrigin` then follows its row). `forTenantId` is undefined on create.
 */
export function subdomainField(
  env: Pick<Env, "TENANT_BASE_DOMAIN" | "PUBLIC_ORIGIN">,
  forTenantId: string | undefined,
  form: FormData,
  t: TFunction,
  errors: FieldErrors,
): string | undefined {
  const parsed = parseSubdomain(str(form, "subdomain"));
  const owner = ownerHost(env);
  const bases = parseBaseDomains(env.TENANT_BASE_DOMAIN) ?? [];
  if (
    parsed.ok &&
    forTenantId !== TENANT_1_ID &&
    owner !== null &&
    bases.some((b) => `${parsed.value}.${b}` === owner)
  )
    return take(errors, "subdomain", { ok: false, reason: "reserved" }, () =>
      t("admin.tenants.msg.subdomainReserved"),
    );
  return take(errors, "subdomain", parsed, (r) =>
    r === "reserved"
      ? t("admin.tenants.msg.subdomainReserved")
      : t("admin.tenants.msg.subdomainInvalid"),
  );
}

/** `undefined` = refused (see `errors`); `null` = no custom host. */
export function customHostField(
  env: Pick<Env, "TENANT_BASE_DOMAIN" | "LEGACY_HOSTS" | "PUBLIC_ORIGIN">,
  /** Tenant #1 may keep the PUBLIC_ORIGIN host (it is its own). */
  forTenantId: string | undefined,
  form: FormData,
  t: TFunction,
  errors: FieldErrors,
): string | null | undefined {
  return take(
    errors,
    "customHost",
    parseCustomHost(str(form, "customHost"), {
      baseDomains: parseBaseDomains(env.TENANT_BASE_DOMAIN) ?? [],
      legacyHosts: env.LEGACY_HOSTS,
      ownerHost: forTenantId === TENANT_1_ID ? null : ownerHost(env),
    }),
    (r) =>
      r === "inBase"
        ? t("admin.tenants.msg.hostInBase")
        : r === "reserved"
          ? t("admin.tenants.msg.hostReserved")
          : t("admin.tenants.msg.hostInvalid"),
  );
}

/** `undefined` = refused; `null` = no cap. */
export function maxGalleriesField(
  form: FormData,
  t: TFunction,
  errors: FieldErrors,
): number | null | undefined {
  return take(
    errors,
    "maxGalleries",
    parseMaxGalleries(str(form, "maxGalleries")),
    () => t("admin.tenants.msg.maxInvalid"),
  );
}

export function emailField(
  form: FormData,
  t: TFunction,
  errors: FieldErrors,
): string | undefined {
  return take(errors, "email", parseAdminEmail(str(form, "email")), () =>
    t("admin.tenants.msg.emailInvalid"),
  );
}

/** The posted tenant id; anything that is not a tenant id is the uniform 404 (never echoed). */
export function tenantIdField(form: FormData): string {
  const id = str(form, "id");
  if (!isTenantId(id)) throw notFound();
  return id;
}
