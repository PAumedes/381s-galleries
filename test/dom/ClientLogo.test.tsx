import { cleanup, render, screen, within } from "@testing-library/react";
import { Outlet, createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ClientPage } from "../../app/components/ClientPage";
import { ClientEditView } from "../../app/components/admin/clients/ClientEditView";
import { GalleryRoutePage } from "../../app/components/GalleryRoutePage";
import type { OpenGallery } from "../../app/components/types";
import { en } from "../../app/i18n/en";
import { es } from "../../app/i18n/es";
import type { ClientPageData } from "../../app/lib/server/client-page";
import type { GalleryRouteData } from "../../app/lib/server/gallery-route";

const V = "0123456789abcdef";
const SRC = `/brand/client-logo/acme?v=${V}`;

function stub(node: () => ReactNode, lang: "es" | "en" = "es") {
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({
        lang,
        messages: lang === "es" ? es : en,
        studioName: "Estudio Test",
        // an uploaded studio logo exists: the client logo must replace it
        logo: { onLight: "aaaaaaaaaaaaaaaa", onDark: null },
      }),
      Component: () => <>{node()}</>,
    },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ visitor: null, favorites: [] })),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const clientPage = (over: Partial<ClientPageData> = {}): ClientPageData => ({
  state: "client",
  clientName: "ACME Corp",
  clientSlug: "acme",
  page: 1,
  pageCount: 1,
  items: [],
  ...over,
});

describe("T6.61 client page header", () => {
  it("shows the client logo (alt = client name) instead of the studio mark", async () => {
    stub(() => (
      <ClientPage
        page={clientPage({ clientLogo: { v: V, name: "ACME Corp" } })}
      />
    ));
    const imgs = (await screen.findAllByRole("img", {
      name: "ACME Corp",
    })) as HTMLImageElement[];
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute("src")).toBe(SRC);
    expect(document.querySelector('img[src^="/brand/logo/"]')).toBeNull();
    expect(document.querySelector("[data-logo=wordmark]")).toBeNull();
  });

  it("is sized so it cannot break the layout: bounded height and width, contained", async () => {
    stub(() => (
      <ClientPage
        page={clientPage({ clientLogo: { v: V, name: "ACME Corp" } })}
      />
    ));
    const img = (await screen.findByRole("img", { name: "ACME Corp" }))
      .className;
    expect(img).toMatch(/\bh-\d+/);
    expect(img).toMatch(/\bmax-w-/);
    expect(img).toContain("object-contain");
    expect(img).toContain("w-auto");
  });

  it("falls back to the studio logo when the client has none", async () => {
    stub(() => <ClientPage page={clientPage()} />);
    await screen.findByRole("heading", { name: "ACME Corp" });
    const studio = document.querySelector('img[src^="/brand/logo/on-light"]');
    expect(studio).not.toBeNull();
    expect(document.querySelector("[data-client-logo]")).toBeNull();
  });

  it("the h1 still names the client", async () => {
    stub(() => (
      <ClientPage
        page={clientPage({ clientLogo: { v: V, name: "ACME Corp" } })}
      />
    ));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(
      "ACME Corp",
    );
  });
});

const gallery: OpenGallery = {
  slug: "boda",
  requireEmail: true,
  title: "Boda Ana",
  eventDate: null,
  coverPhotoId: null,
  allowBulk: true,
  palette: "claro",
  coverLayout: "completa",
  gridStyle: "filas",
  gridGap: "normal",
  sets: [],
};
const open = (over: Partial<GalleryRouteData> = {}, g = gallery) =>
  ({
    state: "open",
    gallery: g,
    photos: [],
    origin: "https://x.test",
    ...over,
  }) as unknown as GalleryRouteData;

describe("T6.61 album page header", () => {
  it("replaces the studio mark with the client logo in the cover and the top bar", async () => {
    stub(() => (
      <GalleryRoutePage
        loaderData={open({
          clientSlug: "acme",
          clientLogo: { v: V, name: "ACME Corp" },
        })}
      />
    ));
    const imgs = (await screen.findAllByRole("img", {
      name: "ACME Corp",
    })) as HTMLImageElement[];
    expect(imgs.length).toBeGreaterThanOrEqual(1);
    for (const i of imgs) {
      expect(i.getAttribute("src")).toBe(SRC);
      expect(i.className).toContain("object-contain");
      expect(i.className).toMatch(/\bmax-w-/);
    }
    expect(document.querySelector('img[src^="/brand/logo/"]')).toBeNull();
  });

  it("over a dark background (dark palette) the logo sits on a white backing so it stays readable", async () => {
    stub(() => (
      <GalleryRoutePage
        loaderData={open(
          { clientSlug: "acme", clientLogo: { v: V, name: "ACME Corp" } },
          { ...gallery, palette: "oscuro" } as OpenGallery,
        )}
      />
    ));
    const imgs = await screen.findAllByRole("img", { name: "ACME Corp" });
    for (const i of imgs) expect(i.className).toContain("bg-white");
  });

  it("over the light palette no backing is added", async () => {
    stub(() => (
      <GalleryRoutePage
        loaderData={open({
          clientSlug: "acme",
          clientLogo: { v: V, name: "ACME Corp" },
        })}
      />
    ));
    const top = (await screen.findAllByRole("img", {
      name: "ACME Corp",
    })) as HTMLImageElement[];
    const nav = top.find((i) => i.closest("nav"));
    expect(nav?.className).not.toContain("bg-white");
  });

  it("without a client logo the studio logo stays (and nothing client-specific renders)", async () => {
    stub(() => <GalleryRoutePage loaderData={open({ clientSlug: "acme" })} />);
    await screen.findAllByRole("navigation");
    expect(
      document.querySelector('img[src^="/brand/logo/on-light"]'),
    ).not.toBeNull();
    expect(document.querySelector('img[src*="client-logo"]')).toBeNull();
  });

  it("the PIN gate never shows the client logo (it is not in the locked payload; the studio mark stays)", async () => {
    stub(() => (
      <GalleryRoutePage
        loaderData={
          {
            state: "locked",
            slug: "boda",
            title: "Boda Ana",
            palette: "claro",
            origin: "https://x.test",
            clientSlug: "acme",
          } as unknown as GalleryRouteData
        }
      />
    ));
    await screen.findByRole("heading", { name: "Boda Ana" });
    expect(document.querySelector('img[src*="client-logo"]')).toBeNull();
  });
});

const base = {
  id: "c1",
  name: "Acme",
  slug: "acme",
  pageEnabled: true,
  defaultMode: "proofing" as const,
  defaultShowOnHome: false,
  hasPin: false,
  logoV: null as string | null,
};
function admin(
  over: Partial<typeof base> = {},
  actionData?: Parameters<typeof ClientEditView>[0]["actionData"],
  lang: "es" | "en" = "es",
) {
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ lang, messages: lang === "es" ? es : en }),
      Component: Outlet,
      children: [
        {
          path: "admin/clients/:id",
          Component: () => (
            <ClientEditView
              client={{ ...base, ...over }}
              albums={[]}
              publicPage={{ visible: 0, reason: "none" }}
              actionData={actionData}
            />
          ),
        },
      ],
    },
  ]);
  return render(<Stub initialEntries={["/admin/clients/c1"]} />);
}
const section = async () =>
  (await screen.findByRole("heading", { name: /Logo del cliente/ })).closest(
    "section",
  )!;

describe("T6.61 admin: client logo section", () => {
  it("without a logo: file upload (multipart, bytes decide), the light-background hint, no remove button", async () => {
    admin();
    const sec = await section();
    const input = sec.querySelector("input[type=file]") as HTMLInputElement;
    expect(input.name).toBe("file");
    expect(input.required).toBe(true);
    expect(input.accept).toContain("image/png");
    expect(input.accept).toContain("image/svg+xml");
    expect(sec.querySelector("form")!.getAttribute("enctype")).toBe(
      "multipart/form-data",
    );
    expect(
      (sec.querySelector("input[name=intent]") as HTMLInputElement).value,
    ).toBe("logoSet");
    expect(
      within(sec).getByText(/Usá un logo que se vea sobre fondo claro/),
    ).toBeTruthy();
    expect(within(sec).getByText(/512 KB/)).toBeTruthy();
    expect(
      within(sec).queryByRole("button", { name: "Quitar logo" }),
    ).toBeNull();
    expect(sec.querySelector("img")).toBeNull();
  });

  it("with a logo: preview by its versioned URL, replace and 'Quitar logo' (confirmed)", async () => {
    admin({ logoV: V });
    const sec = await section();
    const img = sec.querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(SRC);
    expect(img.className).toContain("object-contain");
    expect(
      within(sec).getByRole("button", { name: "Quitar logo" }),
    ).toBeTruthy();
    expect(
      within(sec).getByRole("button", { name: /Reemplazar logo/ }),
    ).toBeTruthy();
    const forms = [...sec.querySelectorAll("form")];
    const intents = forms.map(
      (f) => (f.querySelector("input[name=intent]") as HTMLInputElement).value,
    );
    expect(intents).toEqual(["logoSet", "logoRemove"]);
  });

  it("tells the owner a client PIN hides the logo on the client page", async () => {
    admin({ hasPin: true });
    const sec = await section();
    expect(within(sec).getByText(/PIN/)).toBeTruthy();
  });

  it("with a client PIN there is no preview (the public URL would not load for the admin)", async () => {
    admin({ hasPin: true, logoV: V });
    const sec = await section();
    expect(sec.querySelector("img")).toBeNull();
    expect(within(sec).getByText("Logo en uso")).toBeTruthy();
    expect(
      within(sec).getByRole("button", { name: "Quitar logo" }),
    ).toBeTruthy();
  });

  it("shows the server feedback for the logo intent", async () => {
    admin(
      {},
      {
        intent: "logoSet",
        ok: false,
        error: "El archivo supera los 512 KB.",
      },
    );
    const sec = await section();
    expect(within(sec).getByText("El archivo supera los 512 KB.")).toBeTruthy();
  });

  it("English labels exist", async () => {
    admin({ logoV: V }, undefined, "en");
    await screen.findByRole("heading", { name: /Client logo/ });
    expect(screen.getByRole("button", { name: "Remove logo" })).toBeTruthy();
    expect(screen.getByText(/looks good on a light background/)).toBeTruthy();
  });
});
