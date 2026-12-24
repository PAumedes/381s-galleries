import { and, eq } from "drizzle-orm";
import { photoVisible, schema } from "../../db";
import {
  accessSelect,
  clientIpHash,
  clientOfGallery,
  fingerprintCurrent,
  isAvailable,
  withClientPin,
} from "./access";
import { verifyToken } from "./crypto";
import { mockImageUrl } from "./drive-mock";
import { DriveError } from "./drive-types";
import type { DriveClient } from "./drive-types";
import {
  contentDisposition,
  DL_GET_RATE,
  DL_TOKEN_RATE,
  DL_TOKEN_TTL_SECONDS,
  downloadFilename,
  fileIdFor,
  isTiffDownload,
  isVariant,
  variantAllowed,
} from "./download-shared";
import type { DlEnv, DlToken, DlVariant, PhotoRow } from "./download-shared";
import { NOSNIFF, PRIVATE_NO_STORE, textResponse } from "./http";
import { boundToTenant } from "./tenant";
import { forTenant } from "./tenant-db";
import { inTenant } from "./tenant-scope";
import { hit, retryAfterFor, type RateRule } from "./rate-limit";
import { TIFF_MIME } from "./tiff";
import { rawUserAgent, visitorInfo } from "./visitor-info";

// ------------------------------------------------------------------ /dl/:token

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const BASE_HEADERS = {
  ...NOSNIFF,
  "Referrer-Policy": "no-referrer",
  "Cache-Control": PRIVATE_NO_STORE,
};
const gone = () => textResponse("Gone", 410, BASE_HEADERS);
const badGateway = () => textResponse("Bad gateway", 502, BASE_HEADERS);

/**
 * Failures of a TIFF download (T6.53d) answer in plain words, Spanish then
 * English, with a retry hint and nothing about Drive (no ids, no upstream
 * text). `busy` = Drive quota / rate limit (403, 429): worth waiting longer.
 */
const TIFF_RETRY_SECONDS = { busy: 300, failed: 60 };
const TIFF_MESSAGES = {
  gone: "Este archivo ya no está disponible.\nThis file is no longer available.",
  busy: "El archivo no se pudo descargar ahora (demasiadas descargas). Probá de nuevo en unos minutos.\nThe file could not be downloaded right now (too many downloads). Try again in a few minutes.",
  failed:
    "El archivo no se pudo descargar. Probá de nuevo en un minuto.\nThe file could not be downloaded. Try again in a minute.",
};
/** Drive's quota / rate-limit reasons: worth waiting for. Any other 403 (permission revoked, download not allowed) is final. */
const QUOTA_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "dailyLimitExceeded",
  "quotaExceeded",
  "downloadQuotaExceeded",
  "sharingRateLimitExceeded",
]);
function tiffFailureKind(err: unknown): keyof typeof TIFF_MESSAGES {
  if (!(err instanceof DriveError)) return "failed";
  if (err.status === 429) return "busy";
  if (err.status === 403)
    return err.reason && QUOTA_REASONS.has(err.reason) ? "busy" : "gone";
  return "failed";
}
function tiffFailure(kind: keyof typeof TIFF_MESSAGES): Response {
  if (kind === "gone")
    return textResponse(TIFF_MESSAGES.gone, 410, BASE_HEADERS);
  return textResponse(TIFF_MESSAGES[kind], kind === "busy" ? 503 : 502, {
    ...BASE_HEADERS,
    "Retry-After": String(TIFF_RETRY_SECONDS[kind]),
  });
}

export interface DownloadDeps {
  drive: DriveClient;
  /** The request's tenant: a token for a photo of another tenant is as gone as a forged one. */
  tenantId: string;
}

/** The signed token's claims, or null when forged, expired or malformed. */
async function verifyDownloadToken(
  token: string,
  env: DlEnv,
  tenantId: string,
): Promise<DlToken | null> {
  const claims = await verifyToken<DlToken>(token, env.DOWNLOAD_SECRET);
  if (
    !claims ||
    claims.t !== "dl" ||
    typeof claims.jti !== "string" ||
    typeof claims.g !== "string" ||
    typeof claims.p !== "string" ||
    typeof claims.pf !== "string" ||
    !isVariant(claims.v) ||
    !boundToTenant(claims.tn, tenantId)
  )
    return null;
  return claims;
}

/** 429 when the IP or the token itself has used up its allowance; null otherwise. */
async function downloadRateLimited(
  request: Request,
  env: DlEnv,
  tenantId: string,
  claims: DlToken,
): Promise<Response | null> {
  const limited = async (rule: RateRule, key: string, windowMs?: number) =>
    textResponse("Too Many Requests", 429, {
      ...BASE_HEADERS,
      "Retry-After": String(
        await retryAfterFor(env, tenantId, rule, key, windowMs),
      ),
    });
  const ipHash = await clientIpHash(request, env, { prefix64: true });
  if (
    ipHash &&
    !(await hit(env, tenantId, DL_GET_RATE, `${ipHash}:${claims.g}`))
  )
    return limited(DL_GET_RATE, `${ipHash}:${claims.g}`);
  const exp = (claims as { exp?: number }).exp;
  const ttlMs = Math.max(
    1000,
    typeof exp === "number"
      ? exp * 1000 - Date.now()
      : DL_TOKEN_TTL_SECONDS * 1000,
  );
  if (!(await hit(env, tenantId, DL_TOKEN_RATE, claims.jti, ttlMs)))
    return limited(DL_TOKEN_RATE, claims.jti, ttlMs);
  return null;
}

/** The photo, gallery and Drive file a token still entitles to; null = gone. */
async function loadDownloadTarget(
  env: DlEnv,
  tenantId: string,
  claims: DlToken,
) {
  const [row] = await forTenant(env, tenantId)
    .db.select({ photo: schema.photos, ...accessSelect })
    .from(schema.photos)
    .innerJoin(
      schema.galleries,
      eq(schema.galleries.id, schema.photos.galleryId),
    )
    .leftJoin(schema.clients, clientOfGallery(tenantId))
    .where(
      and(
        inTenant(schema.galleries, tenantId),
        inTenant(schema.photos, tenantId),
        eq(schema.photos.id, claims.p),
        eq(schema.photos.galleryId, claims.g),
        photoVisible,
      ),
    );
  if (!row) return null;
  const { photo } = row;
  const gallery = withClientPin(row);
  if (!isAvailable(gallery)) return null;
  if (!(await fingerprintCurrent(env, tenantId, gallery, claims.pf)))
    return null;
  if (!variantAllowed(gallery, claims.v)) return null;
  if (claims.b && !gallery.allowBulk) return null;
  // A TIFF is one file at a time, never part of a multi-photo / bulk run.
  if (claims.b && isTiffDownload(photo, claims.v)) return null;
  const fileId = fileIdFor(photo, claims.v);
  return fileId ? { photo, gallery, fileId } : null;
}

async function logDownload(
  request: Request,
  env: DlEnv,
  tenantId: string,
  claims: DlToken,
  photo: PhotoRow,
  galleryId: string,
): Promise<void> {
  const info = await visitorInfo(request, env, galleryId, tenantId);
  await forTenant(env, tenantId)
    .db.insert(schema.downloads)
    .values({
      tenantId,
      galleryId,
      photoId: photo.id,
      visitorId: typeof claims.vid === "string" ? claims.vid : null,
      variant: claims.v,
      kind: claims.b ? "bulk" : "single",
      tokenId: claims.jti,
      bulkId: claims.b && claims.b !== "multi" ? claims.b : null,
      ...info,
      ua: rawUserAgent(request),
    })
    .onConflictDoNothing();
}

/** Drive stream (Range forwarded), or the error response (gone / 416 / 502). */
async function fetchDownloadUpstream(
  drive: DriveClient,
  fileId: string,
  req: { range: string | null; ifRange: string | null },
  tiff: boolean,
): Promise<{ upstream: Response } | { error: Response }> {
  try {
    return {
      upstream: await drive.streamFile(fileId, {
        range: req.range ?? undefined,
        ...(req.range && req.ifRange ? { ifRange: req.ifRange } : {}),
      }),
    };
  } catch (err) {
    if (err instanceof DriveError && err.status === 404)
      return { error: tiff ? tiffFailure("gone") : gone() };
    if (err instanceof DriveError && err.status === 416) {
      return {
        error: new Response(null, {
          status: 416,
          headers: { "Cache-Control": PRIVATE_NO_STORE },
        }),
      };
    }
    const status = err instanceof DriveError ? err.status : "error";
    console.error("dl: drive error", status);
    if (!tiff) return { error: badGateway() };
    return { error: tiffFailure(tiffFailureKind(err)) };
  }
}

/**
 * The one byte range that is forwarded to Drive: `bytes=a-b`, `bytes=a-` or
 * `bytes=-n`. Anything else (several ranges, other units, junk) is dropped, so
 * the visitor simply gets the whole file (200): a multipart/byteranges answer
 * would be saved as a corrupt file.
 */
const SINGLE_RANGE = /^bytes=(?:\d+-\d*|-\d+)$/;
const singleRange = (raw: string | null): string | null => {
  const r = raw?.trim() ?? "";
  return SINGLE_RANGE.test(r) ? r : null;
};

/** Drive answered HTML / JSON / multipart where the file's bytes belong. */
const isWebPage = (upstream: Response): boolean =>
  /^(text\/html|application\/json|multipart\/)/i.test(
    upstream.headers.get("Content-Type") ?? "",
  );

/** Attachment response mirroring the upstream status, length and range headers. */
async function attachmentResponse(
  upstream: Response,
  photo: PhotoRow,
  variant: DlVariant,
  isHead: boolean,
): Promise<Response> {
  const tiff = isTiffDownload(photo, variant);
  const type = (upstream.headers.get("Content-Type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const headers = new Headers({
    ...BASE_HEADERS,
    // Drive often labels a TIFF application/octet-stream: it is a TIFF.
    "Content-Type": tiff
      ? TIFF_MIME
      : IMAGE_TYPES.includes(type)
        ? type
        : "image/jpeg",
    "Content-Disposition": contentDisposition(
      downloadFilename(photo.baseName, variant, tiff),
    ),
  });
  for (const h of [
    "Content-Length",
    "Content-Range",
    "Accept-Ranges",
    "ETag",
    "Last-Modified",
  ]) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  // Resume (Range + If-Range) needs a validator: without one, never claim it.
  if (tiff && !headers.has("ETag") && !headers.has("Last-Modified"))
    headers.delete("Accept-Ranges");
  if (isHead) {
    await upstream.body?.cancel();
    return new Response(null, { status: upstream.status, headers });
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

export async function serveDownload(
  request: Request,
  token: string,
  env: DlEnv,
  deps: DownloadDeps,
): Promise<Response> {
  const claims = await verifyDownloadToken(token, env, deps.tenantId);
  if (!claims) return gone();
  const limited = await downloadRateLimited(
    request,
    env,
    deps.tenantId,
    claims,
  );
  if (limited) return limited;
  const target = await loadDownloadTarget(env, deps.tenantId, claims);
  if (!target) return gone();
  const { photo, gallery, fileId } = target;

  const isHead = request.method === "HEAD";
  const log = () =>
    isHead
      ? Promise.resolve()
      : logDownload(request, env, deps.tenantId, claims, photo, gallery.id);

  if (env.DRIVE_MODE === "mock") {
    await log();
    return new Response(null, {
      status: 302,
      headers: {
        ...BASE_HEADERS,
        Location: mockImageUrl(
          photo.id,
          claims.v,
          photo.width ?? 0,
          photo.height ?? 0,
        ),
      },
    });
  }

  const tiff = isTiffDownload(photo, claims.v);
  const fetched = await fetchDownloadUpstream(
    deps.drive,
    fileId,
    {
      range: singleRange(request.headers.get("Range")),
      ifRange: request.headers.get("If-Range"),
    },
    tiff,
  );
  if ("error" in fetched) return fetched.error;
  if (tiff && isWebPage(fetched.upstream)) {
    // A page instead of the file (e.g. Drive's "too large to scan" notice).
    console.error("dl: drive answered a web page instead of the file");
    await fetched.upstream.body?.cancel();
    return tiffFailure("failed");
  }
  await log();
  return attachmentResponse(fetched.upstream, photo, claims.v, isHead);
}
