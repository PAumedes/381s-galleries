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

  it("the built CSS gives interactive controls a pointer only inside [data-admin]", async () => {
    const out: string = await css([]);
    const rule = out.match(/:where\(\[data-admin\]\)[^{]*\{[^}]*\}/g) ?? [];
    const joined = rule.join("\n");
    expect(joined).toContain("cursor: pointer");
    for (const sel of [
      "button",
      "summary",
      "select",
      "label[for]",
      '[role="button"]',
    ])
      expect(joined).toContain(sel);
    expect(joined).toContain("cursor: not-allowed");
    // never applied outside the admin scope
    expect(out).not.toMatch(
      /(^|\n)\s*button:not\(:disabled\)\s*\{[^}]*pointer/,
    );
  });
});
