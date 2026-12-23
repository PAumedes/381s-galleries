import { describe, expect, it } from "vitest";

/**
 * Admin editor addresses are slugs, so every POST of the gallery and client
 * editors must name its row by id (a forgotten one is refused by the server).
 */
const sources = import.meta.glob<string>(
  [
    "../app/components/admin/gallery-edit/*.tsx",
    "../app/components/admin/clients/*.tsx",
    "../app/components/admin/cover-preview/*.tsx",
    "../app/components/admin/{CoverChooser,TileActions,ReorderBars,FocalPicker}.tsx",
  ],
  { query: "?raw", import: "default", eager: true },
);
/** Posts to `/admin/clients`, which creates a row: there is none to name yet. */
const CREATE = "ClientList.tsx";

describe("admin slug URLs: every editor POST carries the row id", () => {
  it("in each <Form method=post>", () => {
    const missing: string[] = [];
    let forms = 0;
    for (const [file, src] of Object.entries(sources)) {
      if (file.endsWith(CREATE)) continue;
      for (const m of src.matchAll(
        /<(?:fetcher\.)?Form\b[\s\S]*?<\/(?:fetcher\.)?Form>/g,
      )) {
        if (!m[0].includes('method="post"')) continue;
        forms++;
        if (!m[0].includes("<RowIdField />"))
          missing.push(`${file}@${m.index}`);
      }
    }
    expect(forms).toBeGreaterThan(15);
    expect(missing).toEqual([]);
  });
  it("and in each programmatic submit", () => {
    for (const [file, src] of Object.entries(sources))
      if (src.includes("useSubmit()")) expect(src, file).toContain("rowId");
  });
});

describe("admin slug URLs: the latency check script posts like the forms", () => {
  it("names the gallery by rowId in its posts", () => {
    const [src] = Object.values(
      import.meta.glob<string>("../scripts/check-cover-latency.mjs", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    );
    expect(src).toMatch(/form: \{ rowId, \.\.\.fields \}/);
  });
});
