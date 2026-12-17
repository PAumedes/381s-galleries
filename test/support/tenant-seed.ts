import { env } from "cloudflare:workers";

/**
 * Two-tenant fixtures (T7.8): a tenant row plus at least one row in EVERY
 * tenant table, so a delete test notices a table the code forgot, and
 * `countAll` to compare tenants row for row. The table list is read from the
 * migrated schema, not typed here.
 */
export const TA = "00000000-0000-4000-8000-0000000000a1";
export const TB = "00000000-0000-4000-8000-0000000000b1";

const run = (sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .run();

/** Every table with a `tenant_id` column (tenant_admins included), from the schema. */
export async function tenantTables(): Promise<string[]> {
  const names = (
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
    ).all<{ name: string }>()
  ).results.map((r) => r.name);
  const out: string[] = [];
  for (const t of names) {
    const cols = (
      await env.DB.prepare(`SELECT name FROM pragma_table_info('${t}')`).all<{
        name: string;
      }>()
    ).results;
    if (cols.some((c) => c.name === "tenant_id")) out.push(t);
  }
  return out;
}

export async function countAll(
  tenantId: string,
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of await tenantTables())
    out[t] = (await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id = ?1`,
    )
      .bind(tenantId)
      .first<{ n: number }>())!.n;
  return out;
}

export async function addTenant(
  id: string,
  subdomain: string,
  extra: { customHost?: string | null; max?: number | null } = {},
) {
  await run(
    "INSERT OR IGNORE INTO tenants (id, subdomain, name, timezone, locale, max_galleries, custom_host) VALUES (?1, ?2, ?3, 'UTC', 'es', ?4, ?5)",
    id,
    subdomain,
    `Studio ${subdomain}`,
    extra.max ?? null,
    extra.customHost ?? null,
  );
}

/** One gallery with photos, versions, a round, a visitor and every stats / settings row. */
export async function seedTenant(id: string, tag: string) {
  const g = `${tag}-gallery`;
  await run(
    "INSERT INTO clients (id, slug, name, tenant_id) VALUES (?1, 'cli', 'Cli', ?2)",
    `${tag}-client`,
    id,
  );
  await run(
    "INSERT INTO galleries (id, drive_folder_id, slug, title, status, client_id, tenant_id) VALUES (?1, ?2, 'boda', 'Boda', 'published', ?3, ?4)",
    g,
    `folder-${tag}`,
    `${tag}-client`,
    id,
  );
  await run(
    "INSERT INTO photos (id, gallery_id, base_name, drive_highres_id, tenant_id) VALUES (?1, ?2, 'IMG1', 'hr', ?3)",
    `${tag}-photo`,
    g,
    id,
  );
  await run(
    "INSERT INTO delivery_rounds (id, gallery_id, number, tenant_id) VALUES (?1, ?2, 1, ?3)",
    `${tag}-round`,
    g,
    id,
  );
  await run(
    "INSERT INTO photo_versions (photo_id, gallery_id, version, round_id, drive_highres_id, tenant_id) VALUES (?1, ?2, 1, NULL, 'h', ?3), (?1, ?2, 2, ?4, 'h2', ?3)",
    `${tag}-photo`,
    g,
    id,
    `${tag}-round`,
  );
  await run(
    "INSERT INTO visitors (id, gallery_id, email, tenant_id) VALUES (?1, ?2, ?3, ?4)",
    `${tag}-visitor`,
    g,
    `${tag}@x.test`,
    id,
  );
  await run(
    "INSERT INTO favorites (gallery_id, visitor_id, photo_id, tenant_id) VALUES (?1, ?2, ?3, ?4)",
    g,
    `${tag}-visitor`,
    `${tag}-photo`,
    id,
  );
  await run(
    "INSERT INTO photo_approvals (gallery_id, photo_id, version, visitor_id, tenant_id) VALUES (?1, ?2, 2, ?3, ?4)",
    g,
    `${tag}-photo`,
    `${tag}-visitor`,
    id,
  );
  await run(
    "INSERT INTO downloads (id, gallery_id, photo_id, visitor_id, variant, kind, token_id, ip_hash, tenant_id) VALUES (?1, ?2, ?3, ?4, 'web', 'single', ?5, 'h', ?6)",
    `${tag}-dl`,
    g,
    `${tag}-photo`,
    `${tag}-visitor`,
    `jti-${tag}`,
    id,
  );
  await run(
    "INSERT INTO gallery_views (gallery_id, visitor_id, ip_hash, tenant_id) VALUES (?1, ?2, 'h', ?3)",
    g,
    `${tag}-visitor`,
    id,
  );
  await run(
    "INSERT INTO rate_limits (key, count, window_start, tenant_id) VALUES ('pin:1.2.3.4:x', 1, 0, ?1), (?2, 1, 0, ?1)",
    id,
    `dlj:jti-${tag}`,
  );
  await run(
    "INSERT INTO settings (tenant_id, key, value) VALUES (?1, 'google_refresh_token', 'secret'), (?1, 'studio_name', ?2)",
    id,
    `Name ${tag}`,
  );
  await run(
    "INSERT INTO ignored_folders (tenant_id, drive_folder_id, deleted_at) VALUES (?1, ?2, '2026-01-01T00:00:00.000Z')",
    id,
    `gone-${tag}`,
  );
  await run(
    "INSERT INTO tenant_admins (email, tenant_id) VALUES (?1, ?2)",
    `${tag}@admin.test`,
    id,
  );
}

/** Put `n` objects of a tenant's prefix into the real test bucket. */
export async function putObjects(id: string, n: number) {
  for (let i = 0; i < n; i += 50)
    await Promise.all(
      Array.from({ length: Math.min(50, n - i) }, (_, k) =>
        env.CACHE.put(`t/${id}/obj-${i + k}`, "x"),
      ),
    );
}

export async function listAll(prefix: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.CACHE.list({ prefix, cursor });
    out.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

/** `n` more photos in the gallery `seedTenant` made for `tag` (one statement). */
export async function addPhotos(id: string, tag: string, n: number) {
  await run(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?3)
     INSERT INTO photos (id, gallery_id, base_name, drive_highres_id, tenant_id)
     SELECT ?1 || '-p' || i, ?2, 'BULK' || i, 'hr', ?4 FROM n`,
    tag,
    `${tag}-gallery`,
    n,
    id,
  );
}
