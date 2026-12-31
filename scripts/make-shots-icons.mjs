// Build-time generator of the platform apex's raster icons from
// public/shots-icon.svg (the source of truth): `node scripts/make-shots-icons.mjs`.
// The artwork's "S" is outlined from Jost (SIL Open Font License 1.1), so no
// font is needed. After changing the icon, also raise the version in
// app/lib/icons.ts.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { ico } from "./ico.mjs";

const PUBLIC = path.join(process.cwd(), "public");
const ICO_SIZES = [16, 32, 48];
const TOUCH_SIZE = 180;

const png = (svg, width) =>
  new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();

/** The raster files, by name in public/, for the given SVG. */
export function shotsIconFiles(svg) {
  // iOS rounds the touch icon itself: a full square, no transparent corners.
  const square = svg.replace(/(<rect [^>]*?) rx="[^"]*"/, "$1");
  return {
    "shots-icon.ico": ico(ICO_SIZES.map((size) => [size, png(svg, size)])),
    "shots-icon-180.png": png(square, TOUCH_SIZE),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const svg = readFileSync(path.join(PUBLIC, "shots-icon.svg"), "utf8");
  for (const [name, data] of Object.entries(shotsIconFiles(svg))) {
    writeFileSync(path.join(PUBLIC, name), data);
    console.log(name, data.length);
  }
}
