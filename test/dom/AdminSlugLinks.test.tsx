import { render, screen } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";
import { ClientList } from "../../app/components/admin/clients/ClientList";
import { GalleryTabs } from "../../app/components/admin/GalleryTabs";
import { RowIdField, RowIdProvider } from "../../app/components/admin/RowId";
import { adminClientPath, adminGalleryPath } from "../../app/lib/admin-paths";
import { editorHref, previewHref } from "../../app/lib/preview-device";

const at = (ui: React.ReactNode) => {
  const Stub = createRoutesStub([{ path: "/", Component: () => ui }]);
  return render(<Stub initialEntries={["/"]} />);
};

describe("admin slug URLs: links", () => {
  it("path builders encode the slug", () => {
    expect(adminGalleryPath("boda")).toBe("/admin/galleries/boda");
    expect(adminGalleryPath("boda", "card")).toBe("/admin/galleries/boda/card");
    expect(adminGalleryPath("a/b?c")).toBe("/admin/galleries/a%2Fb%3Fc");
    expect(adminClientPath("not-models")).toBe("/admin/clients/not-models");
  });
  it("preview and editor links use the slug", () => {
    expect(previewHref("boda", "mobile", "fotos")).toBe(
      "/admin/galleries/boda/preview?device=mobile&tab=fotos",
    );
    expect(editorHref("boda", undefined, "datos")).toBe(
      "/admin/galleries/boda",
    );
  });
  it("the gallery tabs point to slug addresses", async () => {
    at(<GalleryTabs slug="boda" current="datos" />);
    const hrefs = (await screen.findAllByRole("link")).map((a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toContain("/admin/galleries/boda");
    expect(hrefs).toContain("/admin/galleries/boda?tab=fotos");
    expect(hrefs).toContain("/admin/galleries/boda/activity");
    expect(hrefs).toContain("/admin/galleries/boda/favorites");
  });
  it("the client list links by slug", async () => {
    at(
      <ClientList
        clients={[
          {
            id: "0000-uuid",
            name: "Not Models",
            slug: "not-models",
            pageEnabled: true,
            albumCount: 0,
          },
        ]}
        actionData={undefined}
      />,
    );
    const link = await screen.findByRole("link", { name: /Not Models/ });
    expect(link.getAttribute("href")).toBe("/admin/clients/not-models");
  });
  it("RowIdField posts the row of the page", () => {
    const { container } = render(
      <form>
        <RowIdProvider value="g1">
          <RowIdField />
        </RowIdProvider>
      </form>,
    );
    expect(new FormData(container.querySelector("form")!).get("rowId")).toBe(
      "g1",
    );
  });
});
