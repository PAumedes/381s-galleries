import { act } from "@testing-library/react";
import { StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";
import { SearchForm } from "../../app/components/admin/GalleryListParts";

const Stub = createRoutesStub([
  {
    path: "/admin",
    Component: () => <SearchForm filter="todas" q="boda" />,
  },
]);
const page = (
  <StrictMode>
    <Stub initialEntries={["/admin"]} />
  </StrictMode>
);

describe("gallery search box: hydration", () => {
  it("keeps what was typed into the server page before the script ran", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(page);
    document.body.append(container);
    const box = container.querySelector<HTMLInputElement>("input[name=q]")!;
    expect(box.value).toBe("boda");
    box.value = "boda de an";
    const errors: unknown[] = [];
    const root = await act(async () =>
      hydrateRoot(container, page, {
        onRecoverableError: (e) => errors.push(e),
      }),
    );
    expect(errors).toEqual([]);
    expect(container.querySelector("input[name=q]")).toBe(box);
    expect(box.value).toBe("boda de an");
    await act(async () => root.unmount());
    container.remove();
  });
});
