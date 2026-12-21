import { describe, expect, it } from "vitest";
import {
  RESERVED_SUBDOMAINS,
  classifyHost,
  parseBaseDomains,
} from "../app/lib/server/tenant-host";
import { RESERVED_SLUGS } from "../app/lib/server/slug";

const BASE = ["shots.ar"];
const c = (h: string | null | undefined, base = BASE) => classifyHost(h, base);

describe("T7.1 parseBaseDomains", () => {
  it("only undefined means legacy single-tenant mode (null)", () => {
    expect(parseBaseDomains(undefined)).toBeNull();
  });
  it("blank or whitespace is set-but-empty: multi-tenant, fail closed", () => {
    expect(parseBaseDomains("")).toEqual([]);
    expect(parseBaseDomains("   ")).toEqual([]);
    expect(parseBaseDomains(",")).toEqual([]);
  });
  it("splits, trims, lowercases, drops invalid entries and duplicates", () => {
    expect(parseBaseDomains(" Shots.AR , example.com,shots.ar")).toEqual([
      "shots.ar",
      "example.com",
    ]);
    expect(parseBaseDomains("shots.ar., bad host,.x.com,a..b,-x.com")).toEqual(
      [],
    );
  });
  it("set but with no valid entry stays multi-tenant mode (empty list, fail closed)", () => {
    expect(parseBaseDomains("???")).toEqual([]);
  });
});

describe("T7.1 classifyHost", () => {
  it("one label under the base domain is a tenant label", () => {
    expect(c("alice.shots.ar")).toEqual({ kind: "label", label: "alice" });
    expect(c("a-1.shots.ar")).toEqual({ kind: "label", label: "a-1" });
  });
  it("is case-insensitive and ignores a port", () => {
    expect(c("ALICE.Shots.AR")).toEqual({ kind: "label", label: "alice" });
    expect(c("alice.shots.ar:8787")).toEqual({ kind: "label", label: "alice" });
    expect(c("alice.shots.ar:443")).toEqual({ kind: "label", label: "alice" });
  });
  it.each([
    "alice.shots.ar:",
    "alice.shots.ar:abc",
    "alice.shots.ar:123456",
    "alice.shots.ar:80:80",
  ])("rejects a malformed port: %s", (h) =>
    expect(c(h)).toEqual({ kind: "invalid" }),
  );
  it("one trailing dot (FQDN form) is dropped, like legacyRedirect does", () => {
    expect(c("alice.shots.ar.")).toEqual({ kind: "label", label: "alice" });
    expect(c("alice.shots.ar.:443")).toEqual({ kind: "label", label: "alice" });
    expect(c("shots.ar.")).toEqual({ kind: "apex" });
    expect(c("app.shots.ar.")).toEqual({ kind: "reserved" });
    expect(c("gallery.381studios.ar.")).toEqual({
      kind: "external",
      host: "gallery.381studios.ar",
    });
  });
  it("apex is the bare base domain", () => {
    expect(c("shots.ar")).toEqual({ kind: "apex" });
    expect(c("SHOTS.ar:8787")).toEqual({ kind: "apex" });
  });
  it.each(RESERVED_SUBDOMAINS)("reserved: %s", (r) => {
    expect(c(`${r}.shots.ar`)).toEqual({ kind: "reserved" });
    expect(c(`${r.toUpperCase()}.shots.ar`)).toEqual({ kind: "reserved" });
  });
  it("reserves www admin api app mail static and the path-like slugs that make sense", () => {
    for (const r of ["www", "admin", "api", "app", "mail", "static"])
      expect(RESERVED_SUBDOMAINS).toContain(r);
    for (const r of ["img", "dl", "assets", "brand"]) {
      expect(RESERVED_SLUGS).toContain(r);
      expect(RESERVED_SUBDOMAINS).toContain(r);
    }
  });
  it("only ONE label under the base domain is valid", () => {
    expect(c("a.b.shots.ar")).toEqual({ kind: "deep" });
    expect(c("www.alice.shots.ar")).toEqual({ kind: "deep" });
  });
  it("a host that merely ends in or contains the base domain is not under it", () => {
    expect(c("shots.ar.evil.com")).toEqual({
      kind: "external",
      host: "shots.ar.evil.com",
    });
    expect(c("evilshots.ar")).toEqual({
      kind: "external",
      host: "evilshots.ar",
    });
    expect(c("alice.evilshots.ar")).toEqual({
      kind: "external",
      host: "alice.evilshots.ar",
    });
    expect(c("alice.shots.ar.evil.com")).toEqual({
      kind: "external",
      host: "alice.shots.ar.evil.com",
    });
  });
  it("another host is external (candidate for a custom_host)", () => {
    expect(c("gallery.381studios.ar")).toEqual({
      kind: "external",
      host: "gallery.381studios.ar",
    });
  });
  it.each([
    ["empty", ""],
    ["null", null],
    ["undefined", undefined],
    ["double trailing dot", "alice.shots.ar.."],
    ["only a dot", "."],
    ["leading dot", ".shots.ar"],
    ["double dot", "alice..shots.ar"],
    ["space", "ali ce.shots.ar"],
    ["leading space", " alice.shots.ar"],
    ["underscore", "al_ice.shots.ar"],
    ["tab", "alice\t.shots.ar"],
    ["newline", "alice.shots.ar\n"],
    ["slash", "alice.shots.ar/x"],
    ["at sign", "evil.com@alice.shots.ar"],
    ["backslash", "alice\\.shots.ar"],
    ["percent", "al%69ce.shots.ar"],
    ["ipv6", "[::1]"],
    ["leading hyphen label", "-alice.shots.ar"],
    ["trailing hyphen label", "alice-.shots.ar"],
    ["cyrillic a (lookalike)", "аlice.shots.ar"],
    ["unicode e acute", "álice.shots.ar"],
    ["full-width", "ａlice.shots.ar"],
    ["Kelvin sign (lowercases to k)", "Kelvin.shots.ar"],
    ["dotless i", "ıce.shots.ar"],
    ["null byte", "alice\0.shots.ar"],
    ["label of 64 chars", `${"a".repeat(64)}.shots.ar`],
    ["host over 253 chars", `${"a.".repeat(130)}shots.ar`],
  ])("invalid: %s", (_n, h) => {
    expect(c(h as string | null | undefined)).toEqual({ kind: "invalid" });
  });
  it("accepts a 63-char label", () => {
    expect(c(`${"a".repeat(63)}.shots.ar`)).toEqual({
      kind: "label",
      label: "a".repeat(63),
    });
  });
  it("a very long host is rejected without being scanned unboundedly", () => {
    expect(c("a".repeat(100_000) + ".shots.ar")).toEqual({ kind: "invalid" });
  });
  it("punycode labels are plain ASCII: they classify like any label (and simply will not exist)", () => {
    expect(c("xn--lice-9qa.shots.ar")).toEqual({
      kind: "label",
      label: "xn--lice-9qa",
    });
  });
  it("no configured base domain: nothing is a label", () => {
    expect(c("alice.shots.ar", [])).toEqual({
      kind: "external",
      host: "alice.shots.ar",
    });
  });
  it("several base domains: each applies", () => {
    expect(c("a.example.com", ["shots.ar", "example.com"])).toEqual({
      kind: "label",
      label: "a",
    });
    expect(c("example.com", ["shots.ar", "example.com"])).toEqual({
      kind: "apex",
    });
  });
});
