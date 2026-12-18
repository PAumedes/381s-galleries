import { describe, expect, it } from "vitest";
import { legacyRedirect } from "../../app/lib/server/legacy-redirect";

// DEPLOY.md "Pasar a shots.ar" step 7 ("Despues") tells the owner to point
// PUBLIC_ORIGIN at studio.shots.ar and says the undo is "volver PUBLIC_ORIGIN
// al valor anterior". legacyRedirect caches the session.* 301 for a day, so a
// browser/CDN keeps sending visitors to the new host after that rollback.
describe("T7.10 runbook: PUBLIC_ORIGIN change must be undoable", () => {
  it("the session.* redirect to a PUBLIC_ORIGIN that is about to change is not cached for a day", () => {
    const res = legacyRedirect(
      new Request("https://session.381studios.ar/g/some-gallery"),
      {
        PUBLIC_ORIGIN: "https://studio.shots.ar",
        LEGACY_HOSTS: "session.381studios.ar",
      },
    );
    expect(res?.headers.get("Location")).toBe(
      "https://studio.shots.ar/g/some-gallery",
    );
    expect(res?.headers.get("Cache-Control") ?? "").not.toMatch(
      /max-age=\d{3,}/,
    );
  });
});
