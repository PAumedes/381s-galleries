import { describe, expect, it } from "vitest";

/** The admin check scripts (README) find galleries by the list's links. */
const scripts = import.meta.glob<string>("../../scripts/check-*.mjs", {
  query: "?raw",
  import: "default",
  eager: true,
});

describe("admin check scripts follow the new addresses", () => {
  it.each(["check-admin-mobile", "check-cover-latency"])(
    "%s looks for /admin/galleries/ links",
    (name) => {
      const src = scripts[`../../scripts/${name}.mjs`]!;
      expect(src).not.toContain('a[href^="/admin/g/"]');
      expect(src).toContain('a[href^="/admin/galleries/"]');
    },
  );
});
