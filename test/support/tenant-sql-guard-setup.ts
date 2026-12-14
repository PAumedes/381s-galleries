import { enableTenantSqlGuard } from "../../app/lib/server/tenant-db";

// Every workers test runs with the tenant SQL guard on: a statement through
// `forTenant` that touches a tenant table without naming `tenant_id` throws.
enableTenantSqlGuard(true);
