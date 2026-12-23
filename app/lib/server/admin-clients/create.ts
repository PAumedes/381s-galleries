import { redirect } from "react-router";
import type { TFunction } from "../../../i18n/t";
import { adminClientPath } from "../../admin-paths";
import { str } from "../admin-galleries/actions/shared";
import { createClient } from "../clients";
import { clientFail } from "./errors";
import type { ClientActionResult } from "./errors";

/**
 * Name + optional slug (empty = generated from the name); success opens the
 * edit page, or where `after` says (the first-steps wizard goes back to itself).
 */
export async function createIntent(
  env: Env,
  tenantId: string,
  f: FormData,
  t: TFunction,
  after: (slug: string) => string = adminClientPath,
): Promise<ClientActionResult> {
  const slug = str(f, "slug").trim();
  let created: string;
  try {
    created = (
      await createClient(env, tenantId, {
        name: str(f, "name"),
        ...(slug ? { slug } : {}),
      })
    ).slug;
  } catch (err) {
    return clientFail("create", err, t);
  }
  throw redirect(after(created), 303);
}
