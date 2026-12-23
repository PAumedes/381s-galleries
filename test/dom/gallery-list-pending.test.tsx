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
import { GalleryList } from "../../app/components/admin/GalleryList";
import { allMessages } from "../../app/i18n/dictionaries";
import { parseClientFilter, parseFilter } from "../../app/lib/admin-gallery";
import type { Lang } from "../../app/i18n/lang";

const CLIENTS = [
  { id: "c1", name: "Ana", slug: "ana", hasPin: false },
  { id: "c2", name: "Beto", slug: "beto", hasPin: false },
];

const ROW = {
  id: "g1",
  title: "Boda Ana",
  slug: "boda-ana",
  clientName: null,
  client: null,
  eventDate: null,
  status: "published" as const,
  mode: "delivery" as const,
  expiresAt: null,
  expired: false,
  coverPhotoId: null,
  photoCount: 1,
  views: 0,
  downloads: 0,
  issueCount: 0,
  deleting: false,
};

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
    pending: () => waiting.length,
  };
}

/** The page's router hooks, for navigations no control of the list makes. */
const router = {} as {
  go: ReturnType<typeof useNavigate>;
  revalidate: () => Promise<void>;
};

function Page() {
  const d = useLoaderData() as {
    filter: ReturnType<typeof parseFilter>;
    q: string;
    client: string;
  };
  const go = useNavigate();
  const { revalidate } = useRevalidator();
  // Layout effect: it runs in the commit that puts the rows in the DOM, so the
  // hooks are there once a test sees a row (a passive effect may still be due).
  useLayoutEffect(() => {
    Object.assign(router, { go, revalidate });
  });
  return (
    <GalleryList
      galleries={[ROW]}
      filter={d.filter}
      q={d.q}
      clientFilter={d.client}
      clients={CLIENTS}
      total={1}
    />
  );
}

async function show(path = "/admin", lang: Lang = "es") {
  const list = gate();
  const editor = gate();
  await editor.wait(); // every editor load is held
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ lang, messages: allMessages(lang) }),
      shouldRevalidate: () => false,
      HydrateFallback: () => null,
      children: [
        {
          path: "admin",
          Component: Page,
          ErrorBoundary: () => <p>load failed</p>,
          loader: async ({ request }) => {
            const q = new URL(request.url).searchParams;
            const data = {
              filter: parseFilter(q.get("estado")),
              q: q.get("q") ?? "",
              client: parseClientFilter(q.get("cliente")),
            };
            await list.wait();
            return data;
          },
        },
        {
          path: "admin/galleries/:slug",
          loader: async () => {
            await editor.wait();
            return null;
          },
          Component: () => <p>edit page</p>,
        },
      ],
    },
  ]);
  const view = render(<Stub initialEntries={[path]} />);
  await screen.findByRole("link", { name: "Boda Ana" });
  return { ...view, list, editor };
}

const select = () => screen.getByRole<HTMLSelectElement>("combobox");
const choose = async (value: string) => {
  await act(async () => {
    fireEvent.change(select(), { target: { value } });
  });
};
const busy = () => document.querySelector("[aria-busy=true]");
const loadingStatus = (text = "Cargando…") =>
  screen.queryAllByRole("status").filter((s) => s.textContent === text);
const chip = (name: string) => screen.getByRole("link", { name });
const click = async (el: Element) => {
  await act(async () => {
    fireEvent.click(el);
  });
};

const expectIdle = () => {
  expect(busy()).toBeNull();
  expect(loadingStatus()).toHaveLength(0);
};

describe("admin gallery list: pending filter change", () => {
  it("has an empty live region before anything changes, and no busy state", async () => {
    await show();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    expect(status.closest("[aria-busy]")).toBeNull();
    expectIdle();
  });

  it("client change: dims the list and announces Cargando until the data arrives", async () => {
    const { list } = await show();
    const status = screen.getByRole("status");
    await choose("c1");
    expect(list.pending()).toBe(1);
    // The same live region (it pre-existed), outside the busy subtree.
    expect(status.textContent).toBe("Cargando…");
    const area = busy()!;
    expect(area).not.toBeNull();
    expect(area.querySelector("table")).not.toBeNull();
    expect(area.contains(status)).toBe(false);
    expect(area.contains(select())).toBe(false);
    expect(status.closest("[aria-busy]")).toBeNull();
    expect(area.className).toContain("opacity-50");
    await list.release();
    expectIdle();
    expect(status.textContent).toBe("");
    expect(select().value).toBe("c1");
  });

  it("the dropdown shows the new value at once, stays enabled and keeps focus", async () => {
    const { list } = await show();
    const el = select();
    el.focus();
    await choose("c2");
    expect(select().value).toBe("c2");
    expect(select().disabled).toBe(false);
    expect(document.activeElement).toBe(el);
    await list.release();
    expect(select()).toBe(el);
    expect(document.activeElement).toBe(el);
  });

  it("a second change while pending shows the latest value", async () => {
    const { list } = await show();
    await choose("c1");
    await choose("c2");
    expect(select().value).toBe("c2");
    expect(loadingStatus()).toHaveLength(1);
    await list.release();
    expect(select().value).toBe("c2");
    expectIdle();
  });

  it("the spinner and the dimming respect prefers-reduced-motion", async () => {
    await show();
    await choose("c1");
    const spinner = document.querySelector("[data-spinner]")!;
    expect(spinner.getAttribute("aria-hidden")).toBe("true");
    expect(spinner.className).toContain("motion-safe:animate-spin");
    expect(spinner.className).not.toMatch(/(^| )animate-spin/);
    expect(busy()!.className).toContain("motion-reduce:transition-none");
  });

  it("status chip: cue, and the chip is current at once", async () => {
    const { list } = await show();
    await click(chip("Borradores"));
    expect(loadingStatus()).toHaveLength(1);
    expect(busy()).not.toBeNull();
    expect(chip("Borradores").getAttribute("aria-current")).toBe("page");
    expect(chip("Todas").getAttribute("aria-current")).toBeNull();
    await list.release();
    expectIdle();
  });

  it("search submit: cue until the results arrive", async () => {
    const { list } = await show();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "boda" },
    });
    await click(screen.getByRole("button", { name: "Buscar" }));
    expect(loadingStatus()).toHaveLength(1);
    expect(busy()).not.toBeNull();
    await list.release();
    expectIdle();
  });

  it("other controls compose with the filter still loading", async () => {
    await show();
    await choose("c1");
    expect(chip("Borradores").getAttribute("href")).toBe(
      "/admin?estado=borradores&cliente=c1",
    );
    expect(
      document.querySelector<HTMLInputElement>("input[name=cliente]")?.value,
    ).toBe("c1");
  });

  it("no cue for a revalidation of the same list", async () => {
    const { list } = await show("/admin?cliente=c1");
    await act(async () => void router.revalidate());
    expect(list.pending()).toBe(1);
    expectIdle();
  });

  it("no cue when opening a gallery, even from a filtered list", async () => {
    const { editor } = await show("/admin?cliente=c1&estado=publicadas&q=boda");
    await click(document.querySelector("tbody tr")!);
    expect(editor.pending()).toBe(1);
    expectIdle();
    expect(select().value).toBe("c1");
  });

  it("opening a gallery while a filter loads clears the cue", async () => {
    const { list } = await show();
    await choose("c1");
    await click(document.querySelector("tbody tr")!);
    expect(list.pending()).toBe(1);
    expectIdle();
  });

  it("no cue for a navigation that keeps the same filters", async () => {
    const { list } = await show("/admin?deleted=1&cliente=c1");
    await act(async () => void router.go("/admin?cliente=c1"));
    expect(list.pending()).toBe(1);
    expectIdle();
  });

  it("a failed load clears the cue and shows the error", async () => {
    const { list } = await show();
    await choose("c1");
    await list.fail();
    await waitFor(() => expect(screen.getByText("load failed")).toBeTruthy());
    expectIdle();
  });

  const box = () => screen.getByRole<HTMLInputElement>("searchbox");
  const type = (value: string) =>
    fireEvent.change(box(), { target: { value } });

  it("a searched box follows later navigations and keeps its focus", async () => {
    const { list } = await show();
    const el = box();
    el.focus();
    type("boda");
    await click(screen.getByRole("button", { name: "Buscar" }));
    await list.release();
    expect(box().value).toBe("boda");
    await act(async () => void router.go("/admin"));
    expect(box().value).toBe("");
    expect(box()).toBe(el);
    expect(document.activeElement).toBe(el);
  });

  it("text still being typed survives a load that keeps the search", async () => {
    const { list } = await show("/admin?q=boda");
    type("boda de an");
    await choose("c1");
    expect(box().value).toBe("boda de an");
    await list.release();
    await act(async () => void router.revalidate());
    await list.release();
    expect(box().value).toBe("boda de an");
  });

  it("speaks English with the admin in English", async () => {
    await show("/admin", "en");
    await choose("c1");
    expect(loadingStatus("Loading…")).toHaveLength(1);
  });
});
