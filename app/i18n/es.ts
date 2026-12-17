import { esAdmin } from "./es.admin";
import { esHelp } from "./es.help";
import { esWizard } from "./es.wizard";
import { esPublic } from "./es.public";
import { esTenants } from "./es.tenants";

/** Every message, admin included. Public client code must import esPublic instead. */
export const es = {
  ...esPublic,
  ...esAdmin,
  ...esHelp,
  ...esWizard,
  ...esTenants,
} as const;
