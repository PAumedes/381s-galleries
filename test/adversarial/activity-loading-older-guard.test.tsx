import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRoutesStub, useLoaderData } from "react-router";
import { describe, expect, it } from "vitest";
import {
  ActivityView,
  type ActivityViewData,
} from "../../app/components/admin/ActivityView";
import { allMessages } from "../../app/i18n/dictionaries";

const PATH = "/admin/galleries/boda-ana/activity";

const data = {
  gallery: { id: "g1", title: "Boda Ana", slug: "boda-ana" },
  breakdown: { countries: [], devices: [], browsers: [], referrers: [] },
  summary: { views: 0, visitors: 0, photos: 0, bulks: 0 },
  rows: [],
  next: "2026-01-01T00:00:00Z|d0",
  filters: { visitor: "", size: "" },
  visitorOptions: [],
  views: [],
} as unknown as ActivityViewData;

function Page() {
  return <ActivityView data={useLoaderData() as ActivityViewData} />;
}

/** Every load after the first one is held forever. */
async function show(path: string) {
  let calls = 0;
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ lang: "es", messages: allMessages("es") }),
      shouldRevalidate: () => false,
      HydrateFallback: () => null,
      children: [
        {
          path: "admin/galleries/:slug/activity",
          Component: Page,
          loader: () =>
            calls++ === 0 ? data : new Promise<ActivityViewData>(() => {}),
        },
      ],
    },
  ]);
  render(<Stub initialEntries={[path]} />);
  await screen.findByRole("heading", { level: 1 });
  return { started: () => calls - 1 };
}

const older = () =>
  document.querySelector<HTMLAnchorElement>("a[href*='cursor=']")!;
const click = async (init?: MouseEventInit) => {
  let notPrevented = true;
  await act(async () => {
    notPrevented = fireEvent.click(older(), init);
  });
  return notPrevented;
};

describe("activity older link: guard", () => {
  // React Router leaves alt-clicks to the browser too (download the link).
  it("leaves alt-click to the browser while loading", async () => {
    await show(PATH);
    await click();
    expect(await click({ altKey: true })).toBe(true);
  });

  // The page also matches with a trailing slash; the link drops it.
  it("shows the cue for Older when the page URL ends in a slash", async () => {
    const { started } = await show(`${PATH}/`);
    await click();
    expect(started()).toBe(1);
    expect(older().getAttribute("aria-disabled")).toBe("true");
  });
});
