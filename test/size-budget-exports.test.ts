import { describe, expect, it } from "vitest";
import * as galleries from "../app/lib/server/admin-galleries";

// T6.38: the facade keeps every name importers used before the split.
describe("T6.38 admin-galleries.ts public runtime exports", () => {
  it("exports the same names", () => {
    expect(Object.keys(galleries).sort()).toEqual(
      [
        "PIN_MAX",
        "PIN_MIN",
        "REORDER_CHUNK",
        "SLUG_MAX",
        "TITLE_MAX",
        "countGalleries",
        "galleryAction",
        "isConstraintError",
        "listGalleries",
        "loadGalleryEdit",
        "photoSetVersion",
      ].sort(),
    );
  });
});

import * as activity from "../app/lib/server/admin-activity";

describe("T6.38 admin-activity.ts public runtime exports", () => {
  it("exports the same names", () => {
    expect(Object.keys(activity).sort()).toEqual(
      [
        "ACTIVITY_PAGE",
        "activityCsv",
        "favoritesTxt",
        "loadActivity",
        "loadFavoritesAdmin",
      ].sort(),
    );
  });
});

import * as googleAuth from "../app/lib/server/google-auth";

describe("T6.38 google-auth.ts public runtime exports", () => {
  it("exports the same names", () => {
    expect(Object.keys(googleAuth).sort()).toEqual(
      [
        "GoogleAuthError",
        "GoogleExchangeError",
        "buildAuthUrl",
        "disconnectGoogleFor",
        "exchangeCode",
        "handleCallback",
        "handleConnect",
        "isGoogleConnectedFor",
        "isOAuthCallbackRequest",
        "serveOAuthCallback",
      ].sort(),
    );
  });
});

import * as logo from "../app/lib/server/logo";

describe("T6.38 logo.ts public runtime exports", () => {
  it("exports the same names", () => {
    expect(Object.keys(logo).sort()).toEqual(
      [
        "LOGO_MAX_BYTES",
        "LOGO_TYPES",
        "LOGO_VARIANTS",
        "SETUP_BODY_MAX_BYTES",
        "getLogoVersions",
        "isLogoVariant",
        "readBodyLimited",
        "resetLogos",
        "saveLogo",
        "serveLogo",
        // T7.12: the homepage reads an uploaded logo's version from its row.
        "storedLogoVersion",
        "validateLogo",
      ].sort(),
    );
  });
});

import * as warm from "../app/lib/server/warm";

describe("T6.38 warm.ts public runtime exports", () => {
  it("exports the same names", () => {
    expect(Object.keys(warm).sort()).toEqual(
      [
        "COVER_WARM_BUDGET",
        "COVER_WARM_VARIANTS",
        "WARM_BACKOFF_MS",
        "WARM_DRIVE_BUDGET",
        "WARM_IDLE_MS",
        "WARM_SELECT_LIMIT",
        "WARM_VARIANTS",
        "expectedWarmKey",
        "markWarmed",
        "runScheduledWarm",
        "warmBatch",
        "warmCoverPhoto",
        "warmProgress",
      ].sort(),
    );
  });
});
