import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GalleryView } from "../../app/components/GalleryView";
import type { GalleryPhoto, OpenGallery } from "../../app/components/types";
import { en } from "../../app/i18n/en";
import { es } from "../../app/i18n/es";

/** T6.60: the Slideshow button of the gallery page and how it opens the lightbox. */
const base = (id: string, i: number, set: string): GalleryPhoto => ({
  id,
  width: 3000,
  height: 2000,
  set,
  variants: { web: true, ig: false },
  v: `v${i}`,
});
const card = (id: string, set: string): GalleryPhoto => ({
  ...base(id, 0, set),
  width: null,
  height: null,
  noPreview: true,
  tiff: { name: `${id}.tif`, bytes: 10 },
});
const PHOTOS: GalleryPhoto[] = [
  card("Cer0", "Ceremonia"),
  base("Cer1", 1, "Ceremonia"),
  base("Cer2", 2, "Ceremonia"),
  base("Fie0", 3, "Fiesta"),
  base("Fie1", 4, "Fiesta"),
];

const gallery = (over: Partial<OpenGallery> = {}): OpenGallery => ({
  slug: "boda",
  requireEmail: false,
  title: "Boda Ana",
  eventDate: "2026-03-14",
  coverPhotoId: "Cer1",
  allowBulk: true,
  allowHighres: true,
  allowWeb: true,
  allowIg: false,
  mode: "delivery",
  palette: "claro",
  coverLayout: "completa",
  gridStyle: "filas",
  gridGap: "normal",
  sets: [
    { name: "Ceremonia", count: 3 },
    { name: "Fiesta", count: 2 },
  ],
  ...over,
});

async function show(
  g: OpenGallery,
  opts: { photos?: GalleryPhoto[]; lang?: "en" | "es"; preview?: boolean } = {},
) {
  const lang = opts.lang ?? "en";
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({
        lang,
        messages: lang === "es" ? es : en,
        studioName: "381 Studios",
      }),
      Component: () => (
        <GalleryView
          gallery={g}
          photos={opts.photos ?? PHOTOS}
          preview={opts.preview}
        />
      ),
    },
  ]);
  render(<Stub initialEntries={["/"]} />);
  await screen.findByRole("heading", { name: "Boda Ana" });
}
const header = () => document.querySelector("nav") as HTMLElement;
const startButton = (name = "Slideshow") =>
  within(header()).queryByRole("button", { name });
const counter = () => screen.getByText(/^\d+ \/ \d+$/).textContent;
const key = (k: string) => fireEvent.keyDown(document.body, { key: k });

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

describe("T6.60 page: Slideshow button", () => {
  it("gallery with the option off: no button in the header, none in the lightbox", async () => {
    await show(gallery());
    expect(startButton()).toBeNull();
    fireEvent.click(document.querySelector("#grid button, #grid a") as Element);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Slideshow" })).toBeNull();
    expect(
      screen.queryByRole("group", { name: "Slideshow controls" }),
    ).toBeNull();
  });

  it("option on: the header button opens the lightbox already playing, on the first photo with an image", async () => {
    await show(gallery({ slideshow: true }));
    fireEvent.click(startButton()!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    // the first photo is a TIFF placeholder card: it is skipped
    expect(counter()).toBe("2 / 5");
    expect(
      screen.getByRole("group", { name: "Slideshow controls" }),
    ).toBeTruthy();
    expect(screen.getByTestId("slideshow-live").textContent).toBe(
      "Slideshow playing",
    );
  });

  it("follows the current tab: only that set's photos, in its order", async () => {
    await show(gallery({ slideshow: true }));
    fireEvent.click(screen.getByRole("button", { name: "Fiesta" }));
    fireEvent.click(startButton()!);
    expect(counter()).toBe("1 / 2");
  });

  it("a tile opened from the grid is NOT playing, but the lightbox offers the button", async () => {
    await show(gallery({ slideshow: true }));
    fireEvent.click(document.querySelector("#grid button, #grid a") as Element);
    expect(
      screen.queryByRole("group", { name: "Slideshow controls" }),
    ).toBeNull();
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Slideshow",
      }),
    ).toBeTruthy();
  });

  it("Escape leaves the slideshow, then closes the lightbox; reopening a tile does not autoplay", async () => {
    await show(gallery({ slideshow: true }));
    fireEvent.click(startButton()!);
    key("Escape");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      screen.queryByRole("group", { name: "Slideshow controls" }),
    ).toBeNull();
    key("Escape");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(document.querySelector("#grid button, #grid a") as Element);
    expect(
      screen.queryByRole("group", { name: "Slideshow controls" }),
    ).toBeNull();
  });

  it("no button when nothing visible has an image (all cards, or an empty favourites tab)", async () => {
    await show(gallery({ slideshow: true }), {
      photos: [card("a", "Ceremonia"), card("b", "Ceremonia")],
    });
    expect(startButton()).toBeNull();
  });

  it("an empty favourites tab has no button", async () => {
    await show(gallery({ slideshow: true }));
    const fav = document.querySelector("nav button[aria-pressed]") as Element;
    await act(async () => {
      fireEvent.click(fav);
    });
    expect(startButton()).toBeNull();
  });

  it("Spanish: the button is Presentación", async () => {
    await show(gallery({ slideshow: true }), { lang: "es" });
    expect(startButton("Presentación")).toBeTruthy();
  });

  it("the admin preview shows it too (read-only, nothing is requested)", async () => {
    await show(gallery({ slideshow: true }), { preview: true });
    expect(startButton()).toBeTruthy();
  });
});
