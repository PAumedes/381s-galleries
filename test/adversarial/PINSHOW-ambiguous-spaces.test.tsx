import { fireEvent, render, screen } from "@testing-library/react";
import { Outlet, createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";
import { CurrentPin } from "../../app/components/admin/CurrentPin";
import { es } from "../../app/i18n/es";

// PINs are stored and verified verbatim (spaces included). "Ver" must show them
// verbatim too: HTML collapses leading, trailing and repeated spaces unless
// white-space is preserved, so the admin would read (and dictate) another PIN.
const PIN = " ab  cd12 ";

describe("revealed PIN with spaces", () => {
  it("preserves white space", async () => {
    const Stub = createRoutesStub([
      {
        id: "root",
        path: "/",
        loader: () => ({ lang: "es", messages: es }),
        Component: Outlet,
        children: [{ path: "x", Component: () => <CurrentPin pin={PIN} /> }],
      },
    ]);
    const { container } = render(<Stub initialEntries={["/x"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Ver" }));
    const el = [...container.querySelectorAll("span")].find(
      (s) => s.textContent === PIN,
    )!;
    expect(el).toBeTruthy();
    expect(el.className).toMatch(/whitespace-(pre|pre-wrap|break-spaces)\b/);
  });
});
