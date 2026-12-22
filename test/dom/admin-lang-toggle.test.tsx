import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { AdminLangToggle } from "../../app/components/admin/AdminLangToggle";
import { en } from "../../app/i18n/en";
import { es } from "../../app/i18n/es";

function setup() {
  let release: () => void = () => {};
  let calls = 0;
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      Component: AdminLangToggle,
      loader: async () => {
        calls++;
        if (calls > 1) await new Promise<void>((r) => (release = r));
        return { lang: calls > 1 ? "en" : "es", messages: calls > 1 ? en : es };
      },
    },
  ]);
  render(<Stub initialEntries={["/"]} />);
  return { release: () => release() };
}

afterEach(() => {
  document.cookie = "admin_lang=; Max-Age=0; Path=/admin";
});

describe("AdminLangToggle (lang-toggle fix)", () => {
  it("buttons show a pointer cursor and a hover state", async () => {
    setup();
    const btn = await screen.findByRole("button", { name: "EN" });
    expect(btn.className).toContain("hover:text-ink");
    expect(btn.className).toContain("aria-disabled:cursor-wait");
  });

  it("shows a pending state and optimistic selection while revalidating", async () => {
    const { release } = setup();
    const group = await screen.findByRole("group");
    expect(group.className).not.toContain("animate-pulse");
    fireEvent.click(screen.getByRole("button", { name: "EN" }));
    const en$ = await screen.findByRole("button", { name: "EN" });
    expect(group.className).toContain("animate-pulse");
    expect(en$.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getByRole("button", { name: "ES" }).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(en$.getAttribute("aria-disabled")).toBe("true");
    expect((en$ as HTMLButtonElement).disabled).toBe(false);
    const es$ = screen.getByRole("button", { name: "ES" });
    expect(es$.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(es$); // ignored while pending
    expect(document.cookie).toContain("admin_lang=en");
    expect(group.className).toContain("motion-reduce:animate-none");
    expect(screen.getByRole("status").textContent).toBe(
      es["admin.lang.changing"],
    );
    await act(async () => release());
    await screen.findByRole("group", { name: "Language" });
    expect(screen.getByRole("group").className).not.toContain("animate-pulse");
    expect(
      screen.getByRole("button", { name: "ES" }).getAttribute("aria-disabled"),
    ).toBe("false");
    expect(document.cookie).toContain("admin_lang=en");
  });
});
