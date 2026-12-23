import { fireEvent, render, screen, within } from "@testing-library/react";
import { Outlet, createRoutesStub } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientPinSection } from "../../app/components/admin/clients/ClientPinSection";
import { PinSection } from "../../app/components/admin/gallery-edit/PinSection";
import { en } from "../../app/i18n/en";
import { es } from "../../app/i18n/es";

const PIN = "zebra-91827364";
const MASK = "••••••";

function show(node: React.ReactNode, lang: "es" | "en" = "es") {
  const messages = lang === "es" ? es : en;
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ lang, messages }),
      Component: Outlet,
      children: [{ path: "x", Component: () => <>{node}</> }],
    },
  ]);
  return render(<Stub initialEntries={["/x"]} />);
}

const gallery = (hasPin: boolean, pin: string | null) => (
  <PinSection
    hasPin={hasPin}
    pin={pin}
    errors={{}}
    busy={false}
    actionData={undefined}
  />
);
const client = (hasPin: boolean, pin: string | null) => (
  <ClientPinSection hasPin={hasPin} pin={pin} data={undefined} />
);

afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["album", gallery],
  ["client", client],
])("current PIN in the %s PIN section", (_, section) => {
  it("is masked until Ver, and can be hidden again", async () => {
    const { container } = show(section(true, PIN));
    const button = await screen.findByRole("button", { name: "Ver" });
    expect(screen.getByText(MASK)).toBeTruthy();
    expect(container.textContent).not.toContain(PIN);
    fireEvent.click(button);
    expect(screen.getByText(PIN)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));
    expect(screen.queryByText(PIN)).toBeNull();
  });

  it("copies the PIN without revealing it, and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { container } = show(section(true, PIN));
    fireEvent.click(await screen.findByRole("button", { name: "Copiar" }));
    expect(writeText).toHaveBeenCalledWith(PIN);
    expect(await screen.findByText("PIN copiado")).toBeTruthy();
    expect(container.textContent).not.toContain(PIN);
  });

  it("says when the copy fails", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("no"));
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show(section(true, PIN));
    fireEvent.click(await screen.findByRole("button", { name: "Copiar" }));
    expect(
      await screen.findByText("No se pudo copiar: tocá Ver y copialo a mano."),
    ).toBeTruthy();
  });

  it("speaks English", async () => {
    show(section(true, PIN), "en");
    expect(await screen.findByRole("button", { name: "Show" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(screen.getByText("Current PIN")).toBeTruthy();
  });

  it.each([
    [
      "es",
      "No se puede mostrar: volvé a definirlo. Si sigue igual, el problema está en la configuración del servidor. El PIN sigue funcionando.",
    ],
    [
      "en",
      "It cannot be shown: set it again. If this stays, the server configuration is at fault. The PIN still works.",
    ],
  ] as const)(
    "PIN with no readable copy (%s): explains, no buttons",
    async (lang, text) => {
      const { container } = show(section(true, null), lang);
      expect(await screen.findByText(text)).toBeTruthy();
      const sec = container.querySelector("section")!;
      expect(
        within(sec).queryByRole("button", { name: /^(Ver|Show|Copiar|Copy)$/ }),
      ).toBeNull();
    },
  );

  it("without a PIN shows neither", async () => {
    show(section(false, null));
    expect(await screen.findByText("Sin PIN")).toBeTruthy();
    expect(screen.queryByText(/No se puede mostrar/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Ver" })).toBeNull();
  });
});
