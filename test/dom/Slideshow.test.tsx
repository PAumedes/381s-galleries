import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { createRoutesStub } from "react-router";
import { en } from "../../app/i18n/en";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Lightbox } from "../../app/components/Lightbox";
import type { GalleryPhoto } from "../../app/components/types";
import { photos, t } from "./fixtures";

/** T6.60: the slideshow inside the lightbox (timing, controls, keys, preload, wake lock). No real browser. */
const card = (id: string): GalleryPhoto => ({
  id,
  width: null,
  height: null,
  set: "A",
  variants: { web: false, ig: false },
  noPreview: true,
  tiff: { name: `${id}.tif`, bytes: 1000 },
});
const withV = (list: GalleryPhoto[]) => list.map((p) => ({ ...p, v: "1" }));
const five = () => withV(photos(5));

let onClose: ReturnType<typeof vi.fn>;
let indexes: number[];

function Harness({
  list = five(),
  start = 0,
  slideshow = { autoStart: true } as { autoStart?: boolean } | null,
}: {
  list?: GalleryPhoto[];
  start?: number;
  slideshow?: { autoStart?: boolean } | null;
}) {
  const [i, setI] = useState(start);
  return (
    <Lightbox
      photos={list}
      index={i}
      t={t}
      onClose={onClose}
      onIndexChange={(n) => {
        indexes.push(n);
        setI(n);
      }}
      slideshow={slideshow ?? undefined}
    />
  );
}

const counter = () => screen.getByText(/^\d+ \/ \d+$/).textContent;
const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const key = (k: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.body, { key: k, ...init });
const live = () => screen.getByTestId("slideshow-live").textContent;
const controls = () =>
  screen.queryByRole("group", { name: "Slideshow controls" });
const playPause = () =>
  screen.getByRole("button", { name: /(Pause|Resume) the slideshow/ });

beforeEach(() => {
  vi.useFakeTimers();
  onClose = vi.fn();
  indexes = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // @ts-expect-error test cleanup of optional browser APIs
  delete navigator.wakeLock;
  // @ts-expect-error test cleanup
  delete window.visualViewport;
  Object.defineProperty(document, "hidden", {
    value: false,
    configurable: true,
  });
});

describe("T6.60 slideshow: starting", () => {
  it("without the option there is no slideshow button, no controls and Space does nothing", () => {
    render(<Harness slideshow={null} />);
    expect(screen.queryByRole("button", { name: "Slideshow" })).toBeNull();
    expect(controls()).toBeNull();
    key(" ");
    tick(60_000);
    expect(indexes).toEqual([]);
  });

  it("with the option on, a Slideshow button in the lightbox starts it, announcing only 'playing'", () => {
    render(<Harness slideshow={{}} />);
    expect(controls()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Slideshow" }));
    expect(controls()).not.toBeNull();
    expect(live()).toBe("Slideshow playing");
    expect(playPause().getAttribute("aria-label")).toBe("Pause the slideshow");
  });

  it("autoStart (opened from the page header) plays at once", () => {
    render(<Harness />);
    expect(controls()).not.toBeNull();
    expect(live()).toBe("Slideshow playing");
  });

  it("starting on a placeholder card moves to the first photo with an image", () => {
    const list = withV([card("c0"), ...photos(2)]);
    render(<Harness list={list} start={0} />);
    expect(indexes).toEqual([1]);
  });

  it("no button when no photo has an image to play", () => {
    render(<Harness list={[card("a"), card("b")]} slideshow={{}} />);
    expect(screen.queryByRole("button", { name: "Slideshow" })).toBeNull();
  });
});

describe("T6.60 slideshow: timing", () => {
  it("advances every 5 seconds by default, not before", () => {
    render(<Harness />);
    tick(4999);
    expect(counter()).toBe("1 / 5");
    tick(1);
    expect(counter()).toBe("2 / 5");
    tick(5000);
    expect(counter()).toBe("3 / 5");
  });

  it("the chooser offers 3, 5 and 8 seconds and applies the new one to the next slide", () => {
    render(<Harness />);
    const select = screen.getByRole("combobox", {
      name: "Seconds per photo",
    }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["3", "5", "8"]);
    expect(select.value).toBe("5");
    fireEvent.change(select, { target: { value: "3" } });
    tick(2999);
    expect(counter()).toBe("1 / 5");
    tick(1);
    expect(counter()).toBe("2 / 5");
    fireEvent.change(select, { target: { value: "8" } });
    tick(7999);
    expect(counter()).toBe("2 / 5");
    tick(1);
    expect(counter()).toBe("3 / 5");
  });

  it("loops from the last photo to the first", () => {
    render(<Harness start={4} />);
    tick(5000);
    expect(counter()).toBe("1 / 5");
  });

  it("never shows a placeholder card: it is skipped going forward and when looping", () => {
    const list = withV([
      ...photos(2),
      card("c2"),
      card("c3"),
      ...photos(3).slice(2),
      card("c5"),
    ]);
    render(<Harness list={list} />);
    const seen = [counter()];
    for (let n = 0; n < 5; n++) {
      tick(5000);
      seen.push(counter());
    }
    expect(seen).toEqual([
      "1 / 6",
      "2 / 6",
      "5 / 6",
      "1 / 6",
      "2 / 6",
      "5 / 6",
    ]);
    expect(screen.queryByText("Preview not available")).toBeNull();
  });

  it("a single photo with an image stays put without error", () => {
    render(<Harness list={withV([photos(1)[0], card("c")])} />);
    tick(60_000);
    expect(indexes).toEqual([]);
    expect(live()).toBe("Slideshow playing");
  });

  it("closing the lightbox stops the timer", () => {
    const { unmount } = render(<Harness />);
    unmount();
    tick(60_000);
    expect(indexes).toEqual([]);
  });
});

describe("T6.60 slideshow: pause and play", () => {
  it("the button pauses (announced) and resumes", () => {
    render(<Harness />);
    fireEvent.click(playPause());
    expect(live()).toBe("Slideshow paused");
    expect(playPause().getAttribute("aria-label")).toBe("Resume the slideshow");
    tick(30_000);
    expect(counter()).toBe("1 / 5");
    fireEvent.click(playPause());
    expect(live()).toBe("Slideshow playing");
    tick(5000);
    expect(counter()).toBe("2 / 5");
  });

  it("Space toggles and is default-prevented; on a focused button it is left to the button", () => {
    render(<Harness />);
    const ev = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    act(() => void document.body.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
    expect(live()).toBe("Slideshow paused");
    const onButton = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    act(() => void playPause().dispatchEvent(onButton));
    expect(onButton.defaultPrevented).toBe(false);
    expect(live()).toBe("Slideshow paused");
    key(" ");
    expect(live()).toBe("Slideshow playing");
  });

  it("a press on the photo (click, swipe start) pauses; a press on the controls does not", () => {
    render(<Harness />);
    fireEvent.pointerDown(playPause(), { pointerType: "mouse" });
    expect(live()).toBe("Slideshow playing");
    fireEvent.pointerDown(screen.getByTestId("lightbox-img"), {
      pointerType: "touch",
      pointerId: 1,
    });
    expect(live()).toBe("Slideshow paused");
    tick(30_000);
    expect(counter()).toBe("1 / 5");
  });

  it("the side arrows pause too (a click is an interaction)", () => {
    render(<Harness />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Next" }), {
      pointerType: "touch",
      pointerId: 2,
    });
    expect(live()).toBe("Slideshow paused");
  });

  it("hiding the tab pauses and it stays paused when the tab returns", () => {
    render(<Harness />);
    Object.defineProperty(document, "hidden", {
      value: true,
      configurable: true,
    });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(live()).toBe("Slideshow paused");
    Object.defineProperty(document, "hidden", {
      value: false,
      configurable: true,
    });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    tick(30_000);
    expect(counter()).toBe("1 / 5");
    expect(live()).toBe("Slideshow paused");
  });

  it("pinch-zooming pauses", () => {
    const vv = Object.assign(new EventTarget(), { scale: 1 });
    Object.defineProperty(window, "visualViewport", {
      value: vv,
      configurable: true,
    });
    render(<Harness />);
    vv.scale = 2;
    act(() => void vv.dispatchEvent(new Event("resize")));
    expect(live()).toBe("Slideshow paused");
  });
});

describe("T6.60 slideshow: keys", () => {
  it("arrows step (skipping cards, looping) and keep playing with a fresh countdown", () => {
    const list = withV([...photos(2), card("c2"), ...photos(5).slice(3)]);
    render(<Harness list={list} />);
    tick(3000);
    key("ArrowRight");
    expect(counter()).toBe("2 / 5");
    key("ArrowRight");
    expect(counter()).toBe("4 / 5");
    key("ArrowRight");
    key("ArrowRight");
    expect(counter()).toBe("1 / 5");
    key("ArrowLeft");
    expect(counter()).toBe("5 / 5");
    expect(live()).toBe("Slideshow playing");
    tick(4999);
    expect(counter()).toBe("5 / 5");
    tick(1);
    expect(counter()).toBe("1 / 5");
  });

  it("Space on the focused Close button pauses and its release does not click it", () => {
    render(<Harness />);
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    const up = new KeyboardEvent("keyup", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    act(() => void close.dispatchEvent(up));
    expect(up.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Escape leaves the slideshow first and the lightbox on the next press", () => {
    render(<Harness />);
    key("Escape");
    expect(controls()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    tick(30_000);
    expect(counter()).toBe("1 / 5");
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the open history panel still closes before the slideshow (compare -> history -> slideshow -> lightbox)", async () => {
    const list = withV(photos(3)).map((p, i) =>
      i === 0
        ? {
            ...p,
            ver: 2,
            versions: [
              { n: 1, round: null, at: "2026-03-01T15:00:00.000Z", v: "a" },
              { n: 2, round: 2, at: "2026-03-05T15:00:00.000Z", v: "b" },
            ],
          }
        : p,
    );
    vi.useRealTimers(); // the router resolves its loader asynchronously
    const Stub = createRoutesStub([
      {
        id: "root",
        path: "/",
        loader: () => ({ lang: "en", messages: en, studioName: "381 Studios" }),
        Component: () => <Harness list={list} />,
      },
    ]);
    render(<Stub initialEntries={["/"]} />);
    await screen.findByTestId("versions-toggle");
    fireEvent.click(screen.getByTestId("versions-toggle"));
    expect(screen.getByTestId("versions-panel")).toBeTruthy();
    key("Escape");
    expect(screen.queryByTestId("versions-panel")).toBeNull();
    expect(controls()).not.toBeNull();
    key("Escape");
    expect(controls()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the Exit button leaves only the slideshow", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Exit the slideshow" }));
    expect(controls()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("T6.60 slideshow: preload, wake lock, full screen, motion, announcements", () => {
  class FakeImage {
    static made: FakeImage[] = [];
    sizes = "";
    srcset = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    src = "";
    constructor() {
      FakeImage.made.push(this);
    }
    removeAttribute() {}
    decode() {
      return Promise.resolve();
    }
  }
  const preloaded = () => FakeImage.made.map((i) => i.src);

  it("preloads the next photo to play, across the loop and past placeholder cards", () => {
    FakeImage.made = [];
    vi.stubGlobal("Image", FakeImage);
    const list = withV([
      photos(1)[0],
      card("c1"),
      card("c2"),
      card("c3"),
      card("c4"),
      { ...photos(6)[5], id: "p5" },
    ]);
    const { unmount } = render(<Harness list={list} start={5} />);
    expect(preloaded().some((s) => s.startsWith("/img/p0/"))).toBe(true);
    unmount();
    FakeImage.made = [];
    const many = withV([
      ...photos(2),
      card("c2"),
      card("c3"),
      card("c4"),
      card("c5"),
      ...photos(7).slice(6),
    ]);
    render(<Harness list={many} start={1} />);
    expect(preloaded().some((s) => s.startsWith("/img/p6/"))).toBe(true);
    expect(preloaded().some((s) => s.includes("/c"))).toBe(false);
  });

  const wakeLock = () => {
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ release }));
    Object.defineProperty(navigator, "wakeLock", {
      value: { request },
      configurable: true,
    });
    return { request, release };
  };

  it("holds a screen wake lock while playing, releases it on pause and on exit", async () => {
    const wl = wakeLock();
    render(<Harness />);
    await act(async () => {});
    expect(wl.request).toHaveBeenCalledWith("screen");
    fireEvent.click(playPause());
    await act(async () => {});
    expect(wl.release).toHaveBeenCalledTimes(1);
    fireEvent.click(playPause());
    await act(async () => {});
    expect(wl.request).toHaveBeenCalledTimes(2);
    key("Escape");
    await act(async () => {});
    expect(wl.release).toHaveBeenCalledTimes(2);
  });

  it("releases the wake lock when the lightbox closes while playing", async () => {
    const wl = wakeLock();
    const { unmount } = render(<Harness />);
    await act(async () => {});
    unmount();
    await Promise.resolve();
    expect(wl.release).toHaveBeenCalledTimes(1);
  });

  it("a refused or missing wake lock is harmless", async () => {
    Object.defineProperty(navigator, "wakeLock", {
      value: {
        request: vi.fn(async () => {
          throw new Error("denied");
        }),
      },
      configurable: true,
    });
    render(<Harness />);
    await act(async () => {});
    tick(5000);
    expect(counter()).toBe("2 / 5");
  });

  it("offers full screen only when the browser supports it, on the dialog itself", async () => {
    render(<Harness />);
    expect(screen.queryByRole("button", { name: "Full screen" })).toBeNull();
    cleanup();
    Object.defineProperty(document, "fullscreenEnabled", {
      value: true,
      configurable: true,
    });
    const req = vi.fn(async () => {});
    render(<Harness />);
    const dialog = screen.getByRole("dialog");
    dialog.requestFullscreen = req;
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    await act(async () => {});
    expect(req).toHaveBeenCalledTimes(1);
    // @ts-expect-error cleanup
    delete document.fullscreenEnabled;
  });

  it("leaves full screen when the slideshow ends", async () => {
    Object.defineProperty(document, "fullscreenEnabled", {
      value: true,
      configurable: true,
    });
    render(<Harness />);
    const dialog = screen.getByRole("dialog");
    const exit = vi.fn(async () => {});
    Object.defineProperty(document, "fullscreenElement", {
      value: dialog,
      configurable: true,
    });
    document.exitFullscreen = exit;
    key("Escape");
    expect(exit).toHaveBeenCalled();
    // @ts-expect-error cleanup
    delete document.fullscreenEnabled;
    // @ts-expect-error cleanup
    delete document.fullscreenElement;
  });

  const animate = () => {
    const fn = vi.fn(() => ({ finished: Promise.resolve() }));
    Object.defineProperty(Element.prototype, "animate", {
      value: fn,
      configurable: true,
      writable: true,
    });
    return fn;
  };
  afterEach(() => {
    // @ts-expect-error cleanup
    delete Element.prototype.animate;
  });

  it("a slide change is a plain swap: no animation at all, with or without reduced motion", () => {
    const fn = animate();
    render(<Harness />);
    tick(5000);
    expect(counter()).toBe("2 / 5");
    expect(fn).not.toHaveBeenCalled();
    cleanup();
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("reduce"),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }));
    render(<Harness />);
    tick(5000);
    expect(fn).not.toHaveBeenCalled();
  });

  it("outside the slideshow the usual slide still animates (the swap is slideshow-only)", () => {
    const fn = animate();
    render(<Harness slideshow={{}} />);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(fn).toHaveBeenCalled();
  });

  it("the live region never announces slides, only playing / paused", () => {
    render(<Harness />);
    for (let n = 0; n < 6; n++) tick(5000);
    const texts = screen.getAllByRole("status").map((s) => s.textContent);
    expect(texts.join("|")).not.toMatch(/\d+ \/ \d+/);
    expect(live()).toBe("Slideshow playing");
    key("Escape");
    expect(screen.queryByTestId("slideshow-live")?.textContent ?? "").toBe("");
  });

  it("the controls carry the dictionary's labels (Spanish too)", () => {
    // keys exist in both dictionaries
    return Promise.all([
      import("../../app/i18n/es"),
      import("../../app/i18n/en"),
    ]).then(([{ es }, { en }]) => {
      for (const k of [
        "open",
        "controls",
        "play",
        "pause",
        "exit",
        "interval",
        "seconds",
        "fullscreen",
        "exitFullscreen",
        "playing",
        "paused",
      ]) {
        expect((es as Record<string, string>)[`slideshow.${k}`]).toBeTruthy();
        expect((en as Record<string, string>)[`slideshow.${k}`]).toBeTruthy();
      }
      expect(es["slideshow.open"]).toBe("Presentación");
      expect(en["slideshow.open"]).toBe("Slideshow");
    });
  });
});
