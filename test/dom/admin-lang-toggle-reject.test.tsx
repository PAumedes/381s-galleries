import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { AdminLangToggle } from "../../app/components/admin/AdminLangToggle";
import { es } from "../../app/i18n/es";

vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  useRevalidator: () => ({
    state: "idle",
    revalidate: () => Promise.reject(new Error("network")),
  }),
}));

describe("AdminLangToggle (lang-toggle fix): revalidate rejects", () => {
  it("clears the pending state and leaves no unhandled rejection", async () => {
    const Stub = createRoutesStub([
      {
        id: "root",
        path: "/",
        Component: AdminLangToggle,
        loader: () => ({ lang: "es", messages: es }),
      },
    ]);
    render(<Stub initialEntries={["/"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "EN" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "EN" })
          .getAttribute("aria-disabled"),
      ).toBe("false"),
    );
  });
});
