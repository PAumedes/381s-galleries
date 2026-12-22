import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";
import {
  SetupView,
  type SetupViewData,
} from "../../app/components/admin/SetupView";

const data: SetupViewData = {
  connected: false,
  mock: false,
  rootName: null,
  studioName: "Estudio",
  timezone: "America/Buenos_Aires",
  timezoneGroups: [
    {
      key: "home",
      zones: [
        ["America/Buenos_Aires", "(UTC−03:00) Buenos Aires — Argentina"],
        ["America/Montevideo", "(UTC−03:00) Montevideo — Uruguay"],
      ],
    },
    {
      key: "europe",
      zones: [["Europe/Madrid", "(UTC+01:00) Madrid — España"]],
    },
  ],
  lastSyncAt: null,
  lastError: null,
};

function show(patch: Partial<SetupViewData> = {}) {
  const posted: string[] = [];
  const Stub = createRoutesStub([
    {
      path: "/admin/setup",
      Component: () => (
        <SetupView data={{ ...data, ...patch }} actionData={undefined} />
      ),
      action: async ({ request }) => {
        posted.push(String((await request.formData()).get("timezone")));
        return null;
      },
    },
  ]);
  render(<Stub initialEntries={["/admin/setup"]} />);
  return posted;
}
const select = async () =>
  (await screen.findByRole("combobox", {
    name: /Zona horaria/,
  })) as HTMLSelectElement;

describe("T7.7 time zone dropdown", () => {
  it("is a native select with translated groups and the labels as given", async () => {
    show();
    const s = await select();
    expect(s.tagName).toBe("SELECT");
    expect(s.name).toBe("timezone");
    expect([...s.querySelectorAll("optgroup")].map((g) => g.label)).toEqual([
      "Argentina y países vecinos",
      "Europa",
    ]);
    expect([...s.options].map((o) => o.textContent)).toContain(
      "(UTC+01:00) Madrid — España",
    );
    expect(s.value).toBe("America/Buenos_Aires");
  });
  it("saving without touching it posts the stored value; choosing posts the new id", async () => {
    const posted = show();
    const user = userEvent.setup();
    const s = await select();
    const save = s.form!.querySelector("button[type=submit]") as HTMLElement;
    await user.click(save);
    await user.selectOptions(s, "Europe/Madrid");
    await user.click(save);
    await expect
      .poll(() => posted)
      .toEqual(["America/Buenos_Aires", "Europe/Madrid"]);
  });
  it("the hint no longer asks to type a name", async () => {
    show();
    await select();
    expect(screen.queryByText(/America\/Argentina\/Buenos_Aires/)).toBeNull();
  });
});
