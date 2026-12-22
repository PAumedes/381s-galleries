import { describe, expect, it } from "vitest";
import { en } from "../app/i18n/en";
import { es } from "../app/i18n/es";
import { makeT } from "../app/i18n/t";
import { HELP_SECTIONS } from "../app/lib/help";
import { resolveHelpItem } from "../app/lib/help-text";

// The owner could not tell what "Versions" was for: say it first, plainly.
const LANGS = [
  {
    lang: "es",
    t: makeT("es", es),
    dict: es as Record<string, string>,
    what: /otra vez[^.]*retoc[^.]*ve la nueva[^.]*anterior/i,
    off: /mayoría[^.]*apagad/i,
    on: /prender/i,
    offAgain: /apagar/i,
    loses: [/ya (está|estaba) cargada/i, /favoritas/i, /portada/i],
  },
  {
    lang: "en",
    t: makeT("en", en),
    dict: en as Record<string, string>,
    what: /again[^.]*retouch[^.]*sees the new one[^.]*old one/i,
    off: /most galleries[^.]*off/i,
    on: /turning it on/i,
    offAgain: /turning it off/i,
    loses: [/already loaded/i, /favorites/i, /cover/i],
  },
] as const;

const section = (id: string) =>
  HELP_SECTIONS.find((s) => s.id === id)?.items.map((i) => i.id);

describe.each(LANGS)("versions copy ($lang)", (c) => {
  it("the switch says what it is for, then that most galleries leave it off", () => {
    const [first, second] =
      c.dict["admin.edit.versions.hint"].split(/(?<=\.) /);
    expect(first).toMatch(c.what);
    expect(second).toMatch(c.off);
  });

  it("gives one example with file names", () => {
    expect(c.dict["admin.edit.versions.example"]).toMatch(
      /IMG_0123\.jpg[\s\S]*IMG_0123_v2\.jpg/,
    );
  });

  it("warns about every way of losing favorites and cover", () => {
    const w = c.dict["admin.edit.versions.warning"];
    for (const re of [...c.loses, c.on, c.offAgain]) expect(w).toMatch(re);
    // Any number, `_v1` included, not only `_v2`.
    expect(w).toMatch(/_v (y un número|and a number)/);
  });

  it("the help answers the same two things first", () => {
    const item = HELP_SECTIONS.find((s) => s.id === "versions")!.items[0];
    const [first, second] = resolveHelpItem(item, c.t).a!.split(/(?<=\.) /);
    expect(first).toMatch(c.what);
    expect(second).toMatch(c.off);
  });
});

describe("versions copy: TIFF is its own help section", () => {
  it("keeps the anchors, outside the versions section", () => {
    expect(section("tiff")).toEqual(["versions-tiff", "versions-tiff-client"]);
    expect(section("versions")).not.toContain("versions-tiff");
  });
});
