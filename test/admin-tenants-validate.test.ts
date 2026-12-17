import { describe, expect, it } from "vitest";
import {
  parseAdminEmail,
  parseCustomHost,
  parseMaxGalleries,
  parseSubdomain,
} from "../app/lib/server/admin-tenants/validate";
import { RESERVED_SUBDOMAINS } from "../app/lib/constants";

/** T7.8 owner input rules for the tenant manager. */
const ok = <T>(value: T) => ({ ok: true, value });
const bad = (reason: string) => ({ ok: false, reason });

describe("T7.8 subdomain input", () => {
  it.each([
    ["acme", "acme"],
    ["a", "a"],
    ["a-b", "a-b"],
    ["0", "0"],
    ["123", "123"],
    ["  acme  ", "acme"],
    ["ACME", "acme"],
    ["Acme-Studio", "acme-studio"],
    ["a".repeat(32), "a".repeat(32)],
  ])("accepts %j as %j (trimmed, ASCII-lowercased)", (raw, value) => {
    expect(parseSubdomain(raw)).toEqual(ok(value));
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["33 characters", "a".repeat(33)],
    ["leading hyphen", "-acme"],
    ["trailing hyphen", "acme-"],
    ["underscore", "ac_me"],
    ["inner space", "ac me"],
    ["dot (a deeper name)", "a.b"],
    ["trailing dot", "acme."],
    ["leading dot", ".acme"],
    ["the base domain suffix", "acme.shots.ar"],
    ["a port", "acme:8787"],
    ["a scheme", "https://acme"],
    ["a path", "acme/x"],
    ["userinfo", "x@acme"],
    ["unicode letters", "caf\u00e9"],
    ["unicode upper case", "\u00c1CME"],
    ["Kelvin sign (folds to k in some locales)", "\u212Aelvin"],
    ["full-width letters", "\uff41cme"],
    ["a zero-width space", "ac\u200bme"],
    ["a NUL byte", "ac\u0000me"],
    ["a newline", "acme\nx"],
    ["a punycode label (xn--)", "xn--caf-dma"],
    ["hyphens in positions 3-4", "ab--cd"],
    ["percent escapes", "ac%20me"],
    ["an emoji", "a\ud83d\ude00"],
  ])("refuses %s", (_n, raw) => {
    expect(parseSubdomain(raw)).toEqual(bad("invalid"));
  });

  it.each(RESERVED_SUBDOMAINS)(
    "refuses the reserved word %s (any case)",
    (w) => {
      expect(parseSubdomain(w)).toEqual(bad("reserved"));
      expect(parseSubdomain(w.toUpperCase())).toEqual(bad("reserved"));
      expect(parseSubdomain(` ${w} `)).toEqual(bad("reserved"));
    },
  );

  it("allows a label that merely contains a reserved word", () => {
    expect(parseSubdomain("www2")).toEqual(ok("www2"));
    expect(parseSubdomain("my-api")).toEqual(ok("my-api"));
  });
});

describe("T7.8 custom host input", () => {
  const ctx = { baseDomains: ["shots.ar"] };
  it.each([
    ["", null],
    ["   ", null],
    ["gallery.example.com", "gallery.example.com"],
    ["  Gallery.Example.COM ", "gallery.example.com"],
    ["a.b.c.example.org", "a.b.c.example.org"],
    ["xn--caf-dma.example.com", "xn--caf-dma.example.com"],
    ["shots.ar.example.com", "shots.ar.example.com"],
    ["notshots.ar", "notshots.ar"],
  ])("accepts %j as %j", (raw, value) => {
    expect(parseCustomHost(raw, ctx)).toEqual(ok(value));
  });

  it.each([
    ["a bare name (no dot)", "localhost"],
    ["a port", "gallery.example.com:8443"],
    ["a trailing dot", "gallery.example.com."],
    ["a leading dot", ".example.com"],
    ["a scheme", "https://gallery.example.com"],
    ["a path", "gallery.example.com/x"],
    ["userinfo", "me@gallery.example.com"],
    ["an IPv4 address", "203.0.113.7"],
    ["an IPv6 address", "[::1]"],
    ["unicode", "gal\u00e9ria.example.com"],
    ["unicode IDN (must be given as punycode)", "bücher.example"],
    ["an underscore", "my_site.example.com"],
    ["a space", "my site.example.com"],
    ["an empty label", "a..example.com"],
    ["a label over 63 characters", `${"a".repeat(64)}.example.com`],
    ["a name over 253 characters", `${"a.".repeat(130)}com`],
    ["a NUL byte", "a\u0000.example.com"],
    ["a newline", "a.example.com\nb"],
  ])("refuses %s", (_n, raw) => {
    expect(parseCustomHost(raw, ctx)).toEqual(bad("invalid"));
  });

  it("refuses the base domain itself and every name under it (those are labels, never custom hosts)", () => {
    for (const host of [
      "shots.ar",
      "acme.shots.ar",
      "a.b.shots.ar",
      "WWW.SHOTS.AR",
    ])
      expect(parseCustomHost(host, ctx)).toEqual(bad("inBase"));
    expect(
      parseCustomHost("x.other.io", { baseDomains: ["shots.ar", "other.io"] }),
    ).toEqual(bad("inBase"));
  });

  it("refuses a host that LEGACY_HOSTS already redirects", () => {
    expect(
      parseCustomHost("old.example.com", {
        ...ctx,
        legacyHosts: "x.example.com, OLD.example.com.",
      }),
    ).toEqual(bad("reserved"));
  });

  it("without any base domain nothing is under one (the page itself refuses to create then)", () => {
    expect(parseCustomHost("acme.shots.ar", { baseDomains: [] })).toEqual(
      ok("acme.shots.ar"),
    );
  });
});

describe("T7.8 gallery cap input", () => {
  it.each([
    ["", null],
    ["  ", null],
    ["0", 0],
    ["7", 7],
    [" 25 ", 25],
    ["1000000", 1_000_000],
  ])("accepts %j as %j", (raw, value) => {
    expect(parseMaxGalleries(raw)).toEqual(ok(value));
  });
  it.each([
    "-1",
    "1.5",
    "1e3",
    "abc",
    "0x10",
    "+5",
    "5 5",
    "\u0665",
    "9007199254740993",
    "99999999999",
    "NaN",
    "Infinity",
    "007",
  ])("refuses %j", (raw) => {
    expect(parseMaxGalleries(raw)).toEqual(bad("invalid"));
  });
});

describe("T7.8 admin email input", () => {
  it("folds like T7.4 (ASCII only) and trims", () => {
    expect(parseAdminEmail("  Ana@Example.COM ")).toEqual(
      ok("ana@example.com"),
    );
    expect(parseAdminEmail("\u00c9mile@example.com")).toEqual(
      ok("\u00c9mile@example.com"),
    );
    expect(parseAdminEmail("\u212A@example.com")).toEqual(
      ok("\u212A@example.com"),
    );
  });
  it.each([
    "",
    "   ",
    "plain",
    "@example.com",
    "ana@",
    "ana@@example.com",
    "a@b@example.com",
    "ana@example",
    "ana@.com",
    "ana@x..com",
    "ana@x.com.",
    "ana example@x.com",
    "ana@x.com,bob@x.com",
    "ana@x.com;bob@x.com",
    "ana@x.com\nbob@x.com",
    "ana\u0000@x.com",
    `${"a".repeat(250)}@x.com`,
  ])("refuses %j", (raw) => {
    expect(parseAdminEmail(raw)).toEqual(bad("invalid"));
  });
});
