import { TENANT_1_ID } from "../../app/lib/constants";
import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "../../app/db";
import { en } from "../../app/i18n/en";
import { es } from "../../app/i18n/es";
import { GID, after, db, setup, sync, T0 } from "./T6.53b-fix-helpers";
import type { F } from "./T6.53b-fix-helpers";

setup(true);

// A retouch delivered in the v2/ folder (which the help says also works), plus
// a photo that only exists there. Its name has no _v at all.
const files: F[] = [
  ["hr", "A.jpg"],
  ["r2hr", "A.jpg"],
  ["r2hr", "B.jpg"],
];
const photos = () => db.select().from(schema.photos);
const off = () =>
  db
    .update(schema.galleries)
    .set({ versioning: false })
    .where(eq(schema.galleries.id, GID));

it("behaviour: turning it off drops everything delivered in v2/ (passes, documents the loss)", async () => {
  await sync(files, T0);
  const b = (await photos()).find((p) => p.baseName === "B")!;
  await off();
  await sync(files, after(1));
  await sync(files, after(120));
  const left = await photos();
  expect(left.map((p) => p.baseName)).toEqual(["A"]);
  expect(left[0].driveHighresId).toBe("hr/A.jpg"); // the retouched A is gone
  expect(left.some((p) => p.id === b.id)).toBe(false); // favorites/cover cascade
});

it.each([
  ["es", es],
  ["en", en],
])(
  "the warning (%s) says that photos in v2/ folders are lost on turning it off",
  (_l, d) => {
    expect(
      (d as Record<string, string>)["admin.edit.versions.warning"],
    ).toMatch(/v2\/|carpeta|folder/i);
  },
);
