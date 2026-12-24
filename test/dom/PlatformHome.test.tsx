import { render, screen, within } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";
import { HomeSection } from "../../app/components/admin/setup/HomeSection";
import { PlatformHome } from "../../app/components/PlatformHome";
import { PrivacyPage } from "../../app/components/PrivacyPage";

const show = (element: React.ReactElement) => {
  const Stub = createRoutesStub([{ path: "/", Component: () => element }]);
  return render(<Stub initialEntries={["/"]} />);
};

const studios = [
  {
    name: "Ana Fotos",
    url: "https://ana.shots.ar",
    logo: "/brand/studio-logo/ana?v=1",
  },
  { name: "Beto", url: "https://beto.shots.ar", logo: null },
];

describe("T7.12 PlatformHome", () => {
  it("shows the platform, what it is, the studios and the line for clients", () => {
    show(<PlatformHome base="shots.ar" studios={studios} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "shots.ar",
    );
    screen.getByText("Galerías de fotos entregadas por fotógrafos.");
    screen.getByText(
      "¿Buscás tus fotos? Usá el link que te mandó tu fotógrafo.",
    );
    const items = within(screen.getByRole("list")).getAllByRole("link");
    expect(items.map((a) => a.getAttribute("href"))).toEqual([
      "https://ana.shots.ar",
      "https://beto.shots.ar",
    ]);
    // Studio pages stay out of search engines: do not send crawlers there.
    for (const a of items) expect(a.getAttribute("rel")).toBe("nofollow");
    expect(items[0]!.textContent).toBe("Ana Fotos");
    expect(items[0]!.querySelector("img")!.getAttribute("src")).toBe(
      "/brand/studio-logo/ana?v=1",
    );
    expect(items[0]!.querySelector("img")!.getAttribute("alt")).toBe("");
    expect(items[1]!.querySelector("img")).toBeNull();
  });
  it("has the privacy link and ES/EN, and no contact or sign-up link", () => {
    const { container } = show(
      <PlatformHome base="shots.ar" studios={studios} />,
    );
    screen.getByRole("link", { name: "Privacidad" });
    screen.getByRole("link", { name: "EN" });
    const hrefs = [...container.querySelectorAll("a")].map((a) =>
      a.getAttribute("href")!,
    );
    expect(hrefs).toHaveLength(4);
    expect(hrefs.join()).not.toMatch(/mailto|admin|signup/);
  });
  it("with no studios: no list and no empty message", () => {
    const { container } = show(<PlatformHome base="shots.ar" studios={[]} />);
    expect(screen.queryByRole("list")).toBeNull();
    expect(container.textContent).not.toMatch(/ningún|todavía|no hay/i);
    screen.getByText(/¿Buscás tus fotos\?/);
  });
});

describe("T7.12 PrivacyPage on the apex", () => {
  it("speaks for the platform, explains the homepage, names no studio as owner", () => {
    const { container } = show(<PrivacyPage platform="shots.ar" />);
    const text = container.textContent!;
    expect(text).toContain("shots.ar es una plataforma");
    expect(text).toContain("En la página de inicio");
    expect(text).toContain("Google");
    expect(text).toContain("fotógrafo");
    expect(text).not.toContain("Esta aplicación la gestiona");
    // The host logs requests: say so, and never claim a visit goes unrecorded.
    expect(text).toContain("(Cloudflare) guarda registros técnicos");
    expect(text).not.toMatch(/no registra/);
    // Still discloses what galleries record.
    expect(text).toContain("Nunca guardamos tu dirección IP");
  });
  it("a studio's privacy page is unchanged", () => {
    const { container } = show(<PrivacyPage />);
    expect(container.textContent).toContain("Esta aplicación la gestiona");
    expect(container.textContent).not.toContain("En la página de inicio");
  });
});

describe("T7.12 Ajustes card", () => {
  const card = (listed: boolean) =>
    show(
      <HomeSection
        listing={{ domain: "shots.ar", listed }}
        actionData={undefined}
        busy={false}
      />,
    );

  it("is an unchecked box by default, with one sentence on what becomes visible", () => {
    card(false);
    const box = screen.getByRole("checkbox", {
      name: "Mostrar mi estudio en shots.ar",
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    screen.getByText(
      "Cualquiera que entre a shots.ar va a ver el nombre de tu estudio, tu logo y el enlace a tu página. shots.ar aparece en Google y otros buscadores, así que tu nombre y tu logo también pueden aparecer ahí.",
    );
    expect(box.closest("form")!.getAttribute("method")).toBe("post");
  });
  it("reflects the saved value", () => {
    card(true);
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      true,
    );
  });
});
