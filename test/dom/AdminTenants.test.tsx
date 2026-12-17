import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  Outlet,
  createRoutesStub,
  useActionData,
  useLoaderData,
} from "react-router";
import { describe, expect, it, vi } from "vitest";
import { AdminShell } from "../../app/components/admin/AdminShell";
import {
  TenantsView,
  type TenantsViewData,
} from "../../app/components/admin/tenants/TenantsView";
import { en } from "../../app/i18n/en";
import { es } from "../../app/i18n/es";
import type { TenantsActionResult } from "../../app/lib/server/admin-tenants";

/** T7.8 tenant manager screen (DOM only; the server side is test/admin-tenants.test.ts). */
const data: TenantsViewData = {
  baseDomain: "shots.ar",
  tenants: [
    {
      id: "t-owner",
      name: "Owner Studio",
      subdomain: "studio",
      customHost: "gallery.example.com",
      host: "gallery.example.com",
      galleries: 4,
      maxGalleries: null,
      connected: true,
      admins: 1,
      owner: true,
    },
    {
      id: "t-acme",
      name: "Acme",
      subdomain: "acme",
      customHost: null,
      host: "acme.shots.ar",
      galleries: 3,
      maxGalleries: 10,
      connected: false,
      admins: 0,
      owner: false,
    },
  ],
};

function stub(
  actionData?: TenantsActionResult,
  action = vi.fn(async () => null),
  lang: "es" | "en" = "es",
) {
  const messages = lang === "es" ? es : en;
  const Page = () => {
    const loaderData = useLoaderData() as TenantsViewData;
    const posted = useActionData() as TenantsActionResult | undefined;
    return <TenantsView data={loaderData} actionData={posted ?? actionData} />;
  };
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ lang, messages }),
      Component: Outlet,
      children: [
        { path: "admin/tenants", loader: () => data, action, Component: Page },
      ],
    },
  ]);
  return { ...render(<Stub initialEntries={["/admin/tenants"]} />), action };
}

describe("T7.8 TenantsView", () => {
  it("lists each studio with its address, galleries / cap, Google state and admins", async () => {
    stub();
    const acme = (await screen.findByText("Acme")).closest("li")!;
    expect(within(acme).getByText(/acme\.shots\.ar/)).toBeTruthy();
    expect(within(acme).getByText("Galerías: 3 de 10")).toBeTruthy();
    expect(within(acme).getByText("Google conectado: no")).toBeTruthy();
    expect(within(acme).getByText("Administradores: 0")).toBeTruthy();
    const owner = screen.getByText("Owner Studio").closest("li")!;
    expect(within(owner).getByText("Galerías: 4 (sin tope)")).toBeTruthy();
    expect(within(owner).getByText("Google conectado: sí")).toBeTruthy();
  });

  it("is in English too", async () => {
    stub(undefined, undefined, "en");
    const acme = (await screen.findByText("Acme")).closest("li")!;
    expect(within(acme).getByText("Galleries: 3 of 10")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create studio" })).toBeTruthy();
  });

  it("the owner's own card has no delete form and a locked custom host", async () => {
    stub();
    const owner = (await screen.findByText("Owner Studio")).closest("li")!;
    expect(
      within(owner).queryByRole("button", { name: /eliminar estudio/i }),
    ).toBeNull();
    expect(
      within(owner).getByText("El estudio principal no se puede eliminar."),
    ).toBeTruthy();
    expect(
      (owner.querySelector('input[name="customHost"]') as HTMLInputElement)
        .readOnly,
    ).toBe(true);
    const acme = screen.getByText("Acme").closest("li")!;
    expect(
      within(acme).getByRole("button", { name: "Eliminar estudio" }),
    ).toBeTruthy();
    expect(
      (acme.querySelector('input[name="customHost"]') as HTMLInputElement)
        .readOnly,
    ).toBe(false);
  });

  it("every per-studio form posts its intent and the studio id; the delete asks for the subdomain", async () => {
    stub();
    const acme = (await screen.findByText("Acme")).closest("li")!;
    const intents = [...acme.querySelectorAll("form")].map((f) => [
      (f.querySelector('input[name="intent"]') as HTMLInputElement).value,
      (f.querySelector('input[name="id"]') as HTMLInputElement).value,
    ]);
    expect(intents).toEqual([
      ["save", "t-acme"],
      ["adminAdd", "t-acme"],
      ["adminRemove", "t-acme"],
      ["delete", "t-acme"],
    ]);
    const confirm = acme.querySelector(
      'input[name="confirm"]',
    ) as HTMLInputElement;
    expect(confirm.required).toBe(true);
    expect(within(acme).getByText(/escribí el subdominio: acme/i)).toBeTruthy();
  });

  it("shows field errors and feedback in the card they belong to only", async () => {
    stub({
      intent: "save",
      ok: false,
      error: "Revisá los campos marcados.",
      fieldErrors: { subdomain: "Ese subdominio ya está en uso." },
      tenantId: "t-acme",
    });
    const acme = (await screen.findByText("Acme")).closest("li")!;
    expect(
      within(acme).getByText("Ese subdominio ya está en uso."),
    ).toBeTruthy();
    const owner = screen.getByText("Owner Studio").closest("li")!;
    expect(
      within(owner).queryByText("Ese subdominio ya está en uso."),
    ).toBeNull();
  });

  it("a finished delete shows the summary at page level", async () => {
    stub({
      intent: "delete",
      ok: true,
      tenantId: "gone",
      del: { done: true, totals: { rows: 42, objects: 7, steps: 3 } },
    });
    expect(
      await screen.findByText(
        "Estudio eliminado: 42 registros y 7 archivos borrados (3 pasos).",
      ),
    ).toBeTruthy();
  });

  it("an unfinished delete posts the next step by itself with the typed subdomain and the progress", async () => {
    const action = vi.fn(async (_a: { request: Request }) => null);
    const { container } = stub(
      {
        intent: "delete",
        ok: true,
        tenantId: "t-acme",
        del: { done: false, totals: { rows: 10, objects: 2, steps: 1 } },
      },
      action as never,
    );
    const acme = (await screen.findByText("Acme")).closest("li")!;
    expect(container).toBeTruthy();
    await waitFor(() => expect(action).toHaveBeenCalled());
    // The typed value is empty in this render: nothing was typed, so the step carries "".
    const body = new URLSearchParams(
      await action.mock.calls[0]![0].request.text(),
    );
    expect(body.get("intent")).toBe("delete");
    expect(body.get("id")).toBe("t-acme");
    expect(JSON.parse(body.get("totals")!)).toEqual({
      rows: 10,
      objects: 2,
      steps: 1,
    });
    expect(within(acme).getByText(/10 registros y 2 archivos/)).toBeTruthy();
  });

  it("stops posting by itself after two answers that removed nothing, and says so", async () => {
    const action = vi.fn(async () => ({
      intent: "delete",
      ok: true,
      tenantId: "t-acme",
      del: { done: false, totals: { rows: 0, objects: 0, steps: 9 } },
    }));
    stub(
      {
        intent: "delete",
        ok: true,
        tenantId: "t-acme",
        del: { done: false, totals: { rows: 0, objects: 0, steps: 1 } },
      },
      action as never,
    );
    expect(await screen.findByText(/No avanza: se detuvo solo/)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 150));
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("a server 'stuck' answer is an error, not another automatic post", async () => {
    const action = vi.fn(async () => null);
    stub(
      {
        intent: "delete",
        ok: false,
        error: "No se pudo avanzar: algo todavía depende de este estudio",
        stuck: true,
        tenantId: "t-acme",
        del: { done: false, totals: { rows: 3, objects: 0, steps: 2 } },
      },
      action as never,
    );
    expect(await screen.findByText(/No se pudo avanzar/)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect(action).not.toHaveBeenCalled();
  });

  it("typing the subdomain and submitting posts it", async () => {
    const action = vi.fn(async (_a: { request: Request }) => null);
    stub(undefined, action as never);
    const acme = (await screen.findByText("Acme")).closest("li")!;
    fireEvent.change(acme.querySelector('input[name="confirm"]')!, {
      target: { value: "acme" },
    });
    fireEvent.click(
      within(acme).getByRole("button", { name: "Eliminar estudio" }),
    );
    await waitFor(() => expect(action).toHaveBeenCalled());
    const body = new URLSearchParams(
      await action.mock.calls[0]![0].request.text(),
    );
    expect(body.get("confirm")).toBe("acme");
    expect(body.get("intent")).toBe("delete");
  });
});

describe("T7.8 the Studios link", () => {
  const status = {
    mock: false,
    connected: true,
    lastSyncAt: null,
    lastError: null,
  };
  function shell(platformOwner: boolean | undefined) {
    const Stub = createRoutesStub([
      {
        id: "root",
        path: "/",
        loader: () => ({ lang: "es", messages: es }),
        Component: Outlet,
        children: [
          {
            path: "admin",
            Component: () => (
              <AdminShell status={{ ...status, platformOwner }}>
                <p>content</p>
              </AdminShell>
            ),
          },
        ],
      },
    ]);
    return render(<Stub initialEntries={["/admin"]} />);
  }
  it("the platform owner sees it", async () => {
    shell(true);
    expect(await screen.findByRole("link", { name: "Estudios" })).toBeTruthy();
  });
  it.each([false, undefined])("nobody else does (%s)", async (flag) => {
    shell(flag);
    await screen.findByText("content");
    expect(screen.queryByRole("link", { name: "Estudios" })).toBeNull();
  });
});
