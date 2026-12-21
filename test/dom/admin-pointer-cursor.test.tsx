import { render } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";
import { AdminShell } from "../../app/components/admin/AdminShell";
// @ts-expect-error plain .mjs helper without types
import { css } from "../support/tailwind-css.mjs";

describe("admin pointer cursor (scoped, lang-toggle follow-up)", () => {
  it("the admin shell root carries the data-admin scoping marker", () => {
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: () => (
          <AdminShell
            status={{
              mock: true,
              connected: false,
              lastSyncAt: null,
              lastError: null,
              platformOwner: false,
            }}
          >
            <p>x</p>
          </AdminShell>
        ),
      },
    ]);
    const { container } = render(<Stub initialEntries={["/"]} />);
    expect(container.querySelector("[data-admin]")).not.toBeNull();
  });

  it("the built CSS gives interactive controls a pointer only inside [data-admin], not in the preview", async () => {
    const rules = parseRules(await css([]));
    const pointer = rules.filter((r) => /cursor:\s*pointer\b/.test(r.body));
    const notAllowed = rules.filter((r) =>
      /cursor:\s*not-allowed\b/.test(r.body),
    );
    expect(pointer.length).toBeGreaterThan(0);
    expect(notAllowed.length).toBeGreaterThan(0);
    // every selector of every pointer rule is scoped to the admin, with the
    // preview carved out and a label over a disabled input left alone
    for (const r of pointer) {
      if (!/\[data-admin\]/.test(r.selector)) continue; // other pre-existing rules
      expect(r.selector).toMatch(/^:where\(\[data-admin\]\)/);
      expect(r.selector).toContain(":not(:where([data-admin-preview] *))");
    }
    const sels = pointer.map((r) => r.selector).join(",");
    for (const want of [
      "button:not(:disabled)",
      '[role="button"]:not([aria-disabled="true"])',
      "summary",
      "label[for]:not(:has(:disabled))",
      "select:not(:disabled)",
    ])
      expect(sels).toContain(want);
    // no unscoped control gets a pointer from the new rule
    for (const r of pointer)
      if (/\bbutton\b/.test(r.selector))
        expect(r.selector).toContain("[data-admin]");
  });

  it("the gallery preview wrapper carries the exclusion marker", async () => {
    const src = (
      await import("../../app/components/admin/AdminGalleryPreview.tsx?raw")
    ).default;
    expect(src).toMatch(/data-admin-preview(?!-)/);
  });
});

/** Flat list of {selector, body} for every rule, descending into at-rules. */
function parseRules(src: string) {
  const out: { selector: string; body: string }[] = [];
  const walk = (text: string) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
        j++;
      }
      const head = text
        .slice(i, open)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .trim();
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith("@")) walk(body);
      else
        out.push({
          selector: head
            .replace(/\s+/g, " ")
            .replace(/\( /g, "(")
            .replace(/ \)/g, ")"),
          body,
        });
      i = j;
    }
  };
  walk(src);
  return out;
}
