import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import {
  createStaticHandler,
  createStaticRouter,
  StaticRouterProvider,
} from "react-router";
import { describe, expect, it } from "vitest";
import { HomeSection } from "../../app/components/admin/gallery-edit/HomeSection";
import { es } from "../../app/i18n/es";

// An album gated by its client's PIN (hasPin false, clientPinned true) never
// appears on the studio home (the home query excludes it) and the server
// refuses showOnHome=1 for it, yet the editor offers an enabled checkbox.
async function render(g: Record<string, unknown>) {
  const routes = [
    {
      id: "root",
      path: "/",
      loader: () => ({ lang: "es", messages: es }),
      children: [
        {
          path: "admin",
          Component: () =>
            h(HomeSection, {
              g: g as never,
              busy: false,
              actionData: undefined,
            }),
        },
      ],
    },
  ];
  const handler = createStaticHandler(routes);
  const ctx = await handler.query(new Request("http://x/admin"));
  const router = createStaticRouter(handler.dataRoutes, ctx);
  return renderToString(
    h(StaticRouterProvider, { router, context: ctx, hydrate: false }),
  );
}

describe("home toggle under a client PIN", () => {
  it("is disabled like it is for an album PIN", async () => {
    const html = await render({
      hasPin: false,
      clientPinned: true,
      status: "published",
      showOnHome: false,
    });
    expect(html).toMatch(/<input[^>]*id="show-on-home"[^>]*disabled/);
  });
});
