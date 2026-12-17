/**
 * Studio management (T7.8), for the platform owner only. Same keys and
 * placeholders as es.tenants.ts (test/i18n-split.test.ts compares them).
 */
import type { esTenants } from "./es.tenants";

export const enTenants = {
  "admin.nav.tenants": "Studios",
  "admin.meta.tenants": "Studios",
  "admin.tenants.title": "Studios",
  "admin.tenants.intro":
    "Each studio has its own address, galleries, Google connection and administrators. Only you, as the platform owner, see this screen.",
  "admin.tenants.empty": "There are no studios yet.",
  "admin.tenants.create.title": "New studio",
  "admin.tenants.create.name": "Name",
  "admin.tenants.create.subdomain": "Subdomain",
  "admin.tenants.create.subdomainHint":
    "One word: plain letters, numbers and hyphens, up to 32 characters. Do not add the domain. It will be {example}.",
  "admin.tenants.create.button": "Create studio",
  "admin.tenants.create.pending": "Creating…",
  "admin.tenants.owner": "Your studio",
  "admin.tenants.stat.host": "Address: {host}",
  "admin.tenants.stat.galleries": "Galleries: {count} of {max}",
  "admin.tenants.stat.galleriesNoCap": "Galleries: {count} (no cap)",
  "admin.tenants.stat.google": "Google connected: {state}",
  "admin.tenants.stat.yes": "yes",
  "admin.tenants.stat.no": "no",
  "admin.tenants.stat.admins": "Administrators: {count}",
  "admin.tenants.edit.title": "Studio details",
  "admin.tenants.field.name": "Name",
  "admin.tenants.field.subdomain": "Subdomain",
  "admin.tenants.field.subdomainHint":
    "Changing it breaks the links already shared: they stop opening.",
  "admin.tenants.field.customHost": "Own domain (optional)",
  "admin.tenants.field.customHostHint":
    "Just the name, for example photos.studio.com. Empty = use the subdomain. The domain must point to this platform.",
  "admin.tenants.field.customHostLocked":
    "The main studio's domain is not changed from here.",
  "admin.tenants.field.max": "Gallery cap",
  "admin.tenants.field.maxHint":
    "Empty = no cap. Every gallery counts, archived ones too: to make room, delete one.",
  "admin.tenants.save": "Save",
  "admin.tenants.saving": "Saving…",
  "admin.tenants.admins.title": "Administrators",
  "admin.tenants.admins.none":
    "No administrators: nobody can sign in to this studio.",
  "admin.tenants.admins.ownerNote":
    "The email configured as owner (ADMIN_EMAIL) always gets into the main studio.",
  "admin.tenants.admins.email": "Email",
  "admin.tenants.admins.add": "Add",
  "admin.tenants.admins.adding": "Adding…",
  "admin.tenants.admins.remove": "Remove",
  "admin.tenants.admins.removeLabel": "Remove {email}",
  "admin.tenants.admins.accessNote":
    "Besides this, the person must be in the Cloudflare Access policy.",
  "admin.tenants.delete.title": "Delete studio",
  "admin.tenants.delete.warn":
    "Permanently deletes all its galleries, cached photos, clients, statistics, settings and its Google connection. Nothing in Google Drive is touched. This cannot be undone.",
  "admin.tenants.delete.confirm": "To confirm, type the subdomain: {subdomain}",
  "admin.tenants.delete.button": "Delete studio",
  "admin.tenants.delete.pending": "Deleting…",
  "admin.tenants.delete.continue": "Keep deleting",
  "admin.tenants.delete.progress":
    "Deleting… {rows} records and {objects} files removed so far ({steps} steps). Keep this page open.",
  "admin.tenants.delete.done":
    "Studio deleted: {rows} records and {objects} files removed ({steps} steps).",
  "admin.tenants.delete.noProgress":
    "No progress: it stopped by itself. Nothing was lost; you can try again later.",
  "admin.tenants.delete.ownerNote": "The main studio cannot be deleted.",
  "admin.tenants.msg.created":
    "Studio “{name}” created. Add an administrator so someone can sign in.",
  "admin.tenants.msg.saved": "Changes saved.",
  "admin.tenants.msg.adminAdded": "Administrator added.",
  "admin.tenants.msg.adminRemoved": "Administrator removed.",
  "admin.tenants.msg.deleting": "Deleting…",
  "admin.tenants.msg.deleted": "Studio deleted.",
  "admin.tenants.msg.nameInvalid":
    "The name must be 1 to {max} characters, with no control characters.",
  "admin.tenants.msg.subdomainInvalid":
    "Use one word with plain letters, numbers and hyphens (up to 32), no dots or domain.",
  "admin.tenants.msg.subdomainReserved": "That word is reserved.",
  "admin.tenants.msg.subdomainTaken": "That subdomain is already in use.",
  "admin.tenants.msg.hostInvalid":
    "Type only the domain name (for example photos.studio.com), without https://, port, trailing slash or accents.",
  "admin.tenants.msg.hostInBase":
    "That domain belongs to the platform: use the subdomain for it.",
  "admin.tenants.msg.hostReserved": "That domain already redirects elsewhere.",
  "admin.tenants.msg.hostTaken": "Another studio already uses that domain.",
  "admin.tenants.msg.hostOwnerLocked":
    "The main studio's domain is not changed from here.",
  "admin.tenants.msg.maxInvalid":
    "Leave it empty (no cap) or type a whole number, 0 or more.",
  "admin.tenants.msg.emailInvalid": "Type a valid email.",
  "admin.tenants.msg.lastAdmin":
    "The last administrator cannot be removed: the studio would be locked out.",
  "admin.tenants.msg.adminNotFound":
    "That email is not an administrator of this studio.",
  "admin.tenants.msg.confirmMismatch":
    "It does not match the studio's subdomain.",
  "admin.tenants.msg.ownerProtected": "The main studio cannot be deleted.",
  "admin.tenants.msg.deleteFailed":
    "Deleting could not be finished (a service failed). Nothing else was lost: submit again to continue.",
  "admin.tenants.msg.deleteStuck":
    "Could not make progress: something still depends on this studio and cannot be removed automatically. Nothing was lost. Try again later or contact support.",
  "admin.tenants.msg.noBaseDomain":
    "The platform's base domain is not configured (TENANT_BASE_DOMAIN).",
} as const satisfies Record<keyof typeof esTenants, string>;
