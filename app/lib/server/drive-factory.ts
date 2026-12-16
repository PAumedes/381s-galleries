import { createDriveClient } from "./drive";
import { createMockDrive } from "./drive-mock";
import type { MockDrive } from "./drive-mock";
import type { DriveClient } from "./drive-types";
import { buildFixtures } from "./fixtures";
import { getTenantAccessToken } from "./google-token";
import { SETTINGS_KEYS, getTenantSetting } from "./settings";

// One in-memory tree per isolate so mutations and the changes token persist.
let mock: MockDrive | undefined;
let mockRootId: string | undefined;

/** Test hook: drop the in-memory mock tree (and its mutations / changes token). */
export function resetMockDrive(): void {
  mock = undefined;
  mockRootId = undefined;
}

/**
 * Drive client of ONE tenant's Google connection (T7.2d): its own refresh
 * token and access cache. Mock mode has a single in-memory tree for the whole
 * isolate (dev and tests only).
 */
export function getTenantDrive(
  env: Env,
  tenantId: string,
  /** Aborts every Drive and OAuth fetch after this many ms (the cron tick sets it; requests do not). */
  opts: { fetchTimeoutMs?: number } = {},
): DriveClient {
  if (env.DRIVE_MODE === "mock") {
    mock ??= createMockDrive();
    return mock;
  }
  // The Google OAuth refresh is an external subrequest too: count it so
  // drive.subrequests() (and the sync budget) reflects every external fetch.
  let oauthFetches = 0;
  const { fetchTimeoutMs } = opts;
  const timed: typeof fetch = (input, init) =>
    fetch(
      input,
      fetchTimeoutMs === undefined
        ? init
        : {
            ...init,
            signal: init?.signal
              ? AbortSignal.any([
                  init.signal,
                  AbortSignal.timeout(fetchTimeoutMs),
                ])
              : AbortSignal.timeout(fetchTimeoutMs),
          },
    );
  const client = createDriveClient(
    (force) =>
      getTenantAccessToken(env, tenantId, {
        forceRefresh: force,
        fetchImpl: (...args) => {
          oauthFetches++;
          return timed(...args);
        },
      }),
    { fetch: timed },
  );
  return {
    ...client,
    subrequests: () => client.subrequests() + oauthFetches,
  };
}

/** The tenant's root folder id from its settings; in mock mode defaults to the fixtures root. */
export async function getRootFolderId(
  env: Pick<Env, "DB" | "DRIVE_MODE">,
  tenantId: string,
): Promise<string | undefined> {
  const id = await getTenantSetting(env, tenantId, SETTINGS_KEYS.driveRootId);
  if (id) return id;
  if (env.DRIVE_MODE === "mock") {
    mockRootId ??= buildFixtures().rootId;
    return mockRootId;
  }
  return undefined;
}
