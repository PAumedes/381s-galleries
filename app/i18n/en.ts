import type { es } from "./es";
import { enAdmin } from "./en.admin";
import { enHelp } from "./en.help";
import { enWizard } from "./en.wizard";
import { enPublic } from "./en.public";
import { enTenants } from "./en.tenants";

/** Every message, admin included. Public client code must import enPublic instead. */
export const en = {
  ...enPublic,
  ...enAdmin,
  ...enHelp,
  ...enWizard,
  ...enTenants,
} as const satisfies Record<keyof typeof es, string>;
