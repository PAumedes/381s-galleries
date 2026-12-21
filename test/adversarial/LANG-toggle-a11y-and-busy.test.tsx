import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRoutesStub, useRevalidator } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { AdminLangToggle } from "../../app/components/admin/AdminLangToggle";
import { es } from "../../app/i18n/es";

function setup(slowAfterFirst = true) {
  let release: () => void = () => {};
  let calls = 0;
  function Page() {
    const r = useRevalidator();
    return (
      <>
        <button onClick={() => void r.revalidate()}>other-refresh</button>
        <AdminLangToggle />
      </>
    );
  }
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      Component: Page,
      loader: async () => {
        calls++;
        if (slowAfterFirst && calls > 1)
          await new Promise<void>((r) => (release = r));
        return { lang: "es", messages: es };
      },
    },
  ]);
  render(<Stub initialEntries={["/"]} />);
  return { release: () => release() };
}

afterEach(() => {
  document.cookie = "admin_lang=; Max-Age=0; Path=/admin";
});

describe("LANG adversarial", () => {
  it("the status live region is not inside an aria-busy=true container (AT suppresses announcements there)", async () => {
    const { release } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "EN" }));
    const status = await screen.findByRole("status");
    expect(status.textContent).toBe(es["admin.lang.changing"]);
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    await act(async () => release());
  });

  it("an unrelated revalidation does not disable the toggle nor announce a language change", async () => {
    const { release } = setup();
    fireEvent.click(
      await screen.findByRole("button", { name: "other-refresh" }),
    );
    await screen.findByRole("group");
    expect(screen.getByRole("status").textContent).toBe("");
    expect(
      (screen.getByRole("button", { name: "EN" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    await act(async () => release());
  });

  it("the clicked button stays focusable while pending (disabled drops keyboard focus)", async () => {
    const { release } = setup();
    const en = await screen.findByRole("button", { name: "EN" });
    en.focus();
    fireEvent.click(en);
    await screen.findByText(es["admin.lang.changing"]);
    expect((en as HTMLButtonElement).disabled).toBe(false);
    await act(async () => release());
  });
});
