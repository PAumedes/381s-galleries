import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Lightbox } from "../../app/components/Lightbox";
import type { GalleryPhoto } from "../../app/components/types";
import { photos, t } from "../dom/fixtures";

const five = (): GalleryPhoto[] => photos(5).map((p) => ({ ...p, v: "1" }));
let indexes: number[];
function Harness({ autoStart = true }: { autoStart?: boolean }) {
  const [i, setI] = useState(0);
  return (
    <Lightbox
      photos={five()}
      index={i}
      t={t}
      onClose={() => {}}
      onIndexChange={(n) => {
        indexes.push(n);
        setI(n);
      }}
      slideshow={{ autoStart }}
    />
  );
}
const live = () => screen.getByTestId("slideshow-live").textContent;

beforeEach(() => {
  vi.useFakeTimers();
  indexes = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("T6.60 adversarial: keyboard", () => {
  it("Space pauses while focus is where the lightbox puts it on open (the Close button)", () => {
    render(<Harness />);
    const focused = document.activeElement as HTMLElement;
    expect(focused.getAttribute("aria-label")).toMatch(/close/i);
    expect(live()).toBe("Slideshow playing");
    // A real Space on a focused <button> also CLICKS it on keyup (closes the
    // lightbox); the handler ignores it, so it neither pauses nor is safe.
    fireEvent.keyDown(focused, { key: " " });
    expect(live()).toBe("Slideshow paused");
  });

  it("holding Space (auto-repeat) does not flip play/pause repeatedly", () => {
    render(<Harness />);
    fireEvent.keyDown(document.body, { key: " " });
    fireEvent.keyDown(document.body, { key: " ", repeat: true });
    expect(live()).toBe("Slideshow paused");
  });

  it("arrow keys on the focused seconds <select> change the interval, not the photo", () => {
    render(<Harness />);
    const select = screen.getByRole("combobox", { name: "Seconds per photo" });
    select.focus();
    fireEvent.keyDown(select, { key: "ArrowRight" });
    act(() => void vi.advanceTimersByTime(0));
    expect(indexes).toEqual([]);
  });

  it("starting from the top bar button does not drop focus to <body>", () => {
    render(<Harness autoStart={false} />);
    const start = screen.getAllByRole("button", { name: "Slideshow" })[0];
    start.focus();
    fireEvent.click(start);
    expect(
      document.activeElement?.closest('[role="dialog"]') ?? null,
    ).not.toBeNull();
  });
});
