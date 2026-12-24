import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useLayoutEffect } from "react";
import {
  createRoutesStub,
  useLoaderData,
  useNavigate,
  useRevalidator,
} from "react-router";
import { describe, expect, it } from "vitest";
import {
  ActivityView,
  type ActivityViewData,
} from "../../app/components/admin/ActivityView";
import { allMessages } from "../../app/i18n/dictionaries";
import type { Lang } from "../../app/i18n/lang";

const PATH = "/admin/galleries/boda-ana/activity";
const CURSOR = "2026-01-01T00:00:00Z|d0";

function dataFor(q: URLSearchParams) {
  return {
    gallery: { id: "g1", title: "Boda Ana", slug: "boda-ana" },
    breakdown: { countries: [], devices: [], browsers: [], referrers: [] },
    summary: { views: 0, visitors: 0, photos: 1, bulks: 0 },
    rows: [
      {
        id: "d1",
        createdAt: "2026-11-16T02:30:00Z",
        email: "ana@example.com",
        variant: "web",
        photoId: "p1",
        name: q.get("cursor") ? "OLDER" : "NEWEST",
        set: null,
      },
    ],
    next: q.get("cursor") ? null : CURSOR,
    filters: {
      visitor: q.get("visitor") ?? "",
      size: q.get("size") ?? "",
    },
    visitorOptions: ["ana@example.com", "bob@example.com"],
    views: [],
  } as unknown as ActivityViewData;
}

/** Loader calls wait until the test releases them (the first one does not). */
function gate() {
  const waiting: { resolve: () => void; reject: (e: Error) => void }[] = [];
  let calls = 0;
  return {
    wait() {
      if (calls++ === 0) return Promise.resolve();
      return new Promise<void>((resolve, reject) =>
        waiting.push({ resolve, reject }),
      );
    },
    async release() {
      await act(async () => {
        waiting.splice(0).forEach((w) => w.resolve());
      });
    },
    async fail() {
      await act(async () => {
        waiting.splice(0).forEach((w) => w.reject(new Error("boom")));
      });
    },
    /** Loads started after the first one. */
    started: () => Math.max(calls - 1, 0),
  };
}

/** The page's router hooks, for navigations no control of the view makes. */
const router = {} as {
  go: ReturnType<typeof useNavigate>;
  revalidate: () => Promise<void>;
};

function Page() {
  const data = useLoaderData() as ActivityViewData;
  const go = useNavigate();
  const { revalidate } = useRevalidator();
  // Layout effect: set in the same commit that puts the rows in the DOM.
  useLayoutEffect(() => {
    Object.assign(router, { go, revalidate });
  });
  return <ActivityView data={data} />;
}

async function show(query = "", lang: Lang = "es") {
  const page = gate();
  const other = gate();
  await other.wait(); // every load of another page is held
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ lang, messages: allMessages(lang) }),
      shouldRevalidate: () => false,
      HydrateFallback: () => null,
      children: [
        {
          path: "admin/galleries/:slug/activity",
          Component: Page,
          ErrorBoundary: () => <p>load failed</p>,
          loader: async ({ request }) => {
            const q = new URL(request.url).searchParams;
            await page.wait();
            return dataFor(q);
          },
        },
        {
          path: "admin/galleries/:slug/favorites",
          loader: async () => {
            await other.wait();
            return null;
          },
          Component: () => <p>favorites page</p>,
        },
      ],
    },
  ]);
  const view = render(<Stub initialEntries={[`${PATH}${query}`]} />);
  await screen.findByRole("heading", { level: 1 });
  return { ...view, page, other };
}

const visitor = () =>
  document.querySelector<HTMLSelectElement>("select[name=visitor]")!;
const size = () =>
  document.querySelector<HTMLSelectElement>("select[name=size]")!;
const older = () =>
  document.querySelector<HTMLAnchorElement>("a[href*='cursor=']")!;
const busy = () => document.querySelector("[aria-busy=true]");
const loading = (text = "Cargando…") =>
  screen.queryAllByRole("status").filter((s) => s.textContent === text);
const click = async (el: Element, init?: MouseEventInit) => {
  let notPrevented = true;
  await act(async () => {
    notPrevented = fireEvent.click(el, init);
  });
  return notPrevented;
};
const filter = async (who: string, what = "") => {
  fireEvent.change(visitor(), { target: { value: who } });
  fireEvent.change(size(), { target: { value: what } });
  await click(screen.getByRole("button", { name: /^(Filtrar|Filter)$/ }));
};
const expectIdle = () => {
  expect(busy()).toBeNull();
  expect(loading()).toHaveLength(0);
  expect(document.querySelector("[data-spinner]")).toBeNull();
};

describe("admin activity tab: loading cue", () => {
  it("has an empty live region and no busy state before anything changes", async () => {
    await show();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    expect(status.closest("[aria-busy]")).toBeNull();
    expectIdle();
  });

  it("visitor filter: dims the downloads and announces Cargando until they arrive", async () => {
    const { page } = await show();
    const status = screen.getByRole("status");
    await filter("bob@example.com");
    expect(page.started()).toBe(1);
    expect(status.textContent).toBe("Cargando…");
    const area = busy()!;
    expect(area.querySelector("table")).not.toBeNull();
    expect(area.className).toContain("opacity-50");
    expect(area.contains(status)).toBe(false);
    expect(area.contains(visitor())).toBe(false);
    expect(status.closest("[aria-busy]")).toBeNull();
    await page.release();
    expectIdle();
    expect(status.textContent).toBe("");
    expect(visitor().value).toBe("bob@example.com");
  });

  it("size filter: same cue, chosen value shown, focus kept on the same element", async () => {
    const { page } = await show();
    const el = size();
    el.focus();
    await filter("", "ig");
    expect(loading()).toHaveLength(1);
    expect(size().value).toBe("ig");
    expect(size().disabled).toBe(false);
    expect(document.activeElement).toBe(el);
    await page.release();
    expect(size()).toBe(el);
    expect(document.activeElement).toBe(el);
  });

  it("controls show the values of a navigation they did not start", async () => {
    const { page } = await show();
    const el = visitor();
    await act(
      async () => void router.go(`${PATH}?visitor=ana%40example.com&size=web`),
    );
    expect(loading()).toHaveLength(1);
    await waitFor(() => expect(visitor().value).toBe("ana@example.com"));
    expect(size().value).toBe("web");
    expect(visitor()).toBe(el);
    await page.release();
    expect(visitor().value).toBe("ana@example.com");
  });

  it("going back restores the previous values in the controls", async () => {
    const { page } = await show();
    await filter("bob@example.com", "ig");
    await page.release();
    await act(async () => void router.go(-1));
    expect(loading()).toHaveLength(1);
    await page.release();
    await waitFor(() => expect(visitor().value).toBe(""));
    expect(size().value).toBe("");
  });

  it("no cue for a revalidation", async () => {
    const { page } = await show("?size=web");
    await act(async () => void router.revalidate());
    expect(page.started()).toBe(1);
    expectIdle();
  });

  it("no cue when the filters stay the same", async () => {
    const { page } = await show();
    await filter(""); // submits ?visitor=&size=, the list already shown
    expect(page.started()).toBe(1);
    expectIdle();
  });

  it("no cue when leaving for another tab", async () => {
    const { other } = await show("?size=web");
    await click(screen.getByRole("link", { name: "Favoritos" }));
    expect(other.started()).toBe(1);
    expectIdle();
  });

  it("leaving while a filter loads clears the cue", async () => {
    await show();
    await filter("bob@example.com");
    await click(screen.getByRole("link", { name: "Favoritos" }));
    expectIdle();
  });

  it("a failed load clears the cue and shows the error", async () => {
    const { page } = await show();
    await filter("bob@example.com");
    await page.fail();
    await waitFor(() => expect(screen.getByText("load failed")).toBeTruthy());
    expectIdle();
  });

  it("speaks English with the admin in English", async () => {
    await show("", "en");
    await filter("bob@example.com");
    expect(loading("Loading…")).toHaveLength(1);
  });
});

describe("admin activity tab: older downloads link", () => {
  it("shows a spinner and pending state, outside the dimmed area, keeping focus", async () => {
    const { page } = await show();
    const link = older();
    link.focus();
    await click(link);
    expect(page.started()).toBe(1);
    expect(loading()).toHaveLength(1);
    expect(link.querySelector("[data-spinner]")).not.toBeNull();
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.textContent).toBe("Más antiguas →");
    expect(busy()!.contains(link)).toBe(false);
    expect(document.activeElement).toBe(link);
    await page.release();
    expect(screen.getByText("OLDER")).toBeTruthy();
    expectIdle();
  });

  it("further clicks while loading do not start another load", async () => {
    const { page } = await show();
    const link = older();
    await click(link);
    expect(await click(link)).toBe(false);
    await click(link);
    expect(page.started()).toBe(1);
  });

  it("is inert, without spinner, while a filter change loads", async () => {
    const { page } = await show();
    await filter("bob@example.com");
    const link = older();
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(link.querySelector("[data-spinner]")).toBeNull();
    await click(link);
    expect(page.started()).toBe(1);
    expect(visitor().value).toBe("bob@example.com");
  });

  it("leaves modified clicks (open in a new tab) to the browser", async () => {
    const { page } = await show();
    const link = older();
    await click(link);
    for (const init of [{ ctrlKey: true }, { metaKey: true }])
      expect(await click(link, init)).toBe(true);
    expect(page.started()).toBe(1);
  });

  it("works again after the load: not marked disabled", async () => {
    const { page } = await show();
    await filter("bob@example.com");
    await page.release();
    const link = older();
    expect(link.getAttribute("aria-disabled")).toBeNull();
    await click(link);
    expect(page.started()).toBe(2);
    expect(link.querySelector("[data-spinner]")).not.toBeNull();
  });
});
