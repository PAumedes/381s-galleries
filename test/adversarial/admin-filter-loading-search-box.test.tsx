import { act, render, screen } from "@testing-library/react";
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
          path: "admin/g/:id",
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

describe("adversarial: the search box during a pending navigation", () => {
  it("follows the destination's search, like the chips and the dropdown", async () => {
    const { list } = await show("/admin?q=boda&cliente=c1");
    const box = () => screen.getByRole<HTMLInputElement>("searchbox");
    expect(box().value).toBe("boda");
    // Sidebar "Galerías" / browser Back: not a control of the list.
    await act(async () => void router.go("/admin"));
    expect(list.pending()).toBe(1);
    expect(select().value).toBe(""); // the other controls already moved on
    expect(box().value).toBe(""); // still "boda": pressing Buscar re-applies it
  });
});
