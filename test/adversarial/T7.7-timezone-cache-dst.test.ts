import { describe, expect, it } from "vitest";
import { timezoneGroups } from "../../app/lib/server/timezone-options";

const BA = "America/Argentina/Buenos_Aires";
const label = (at: string, id: string) =>
  timezoneGroups(BA, "en", new Date(at))
    .flatMap((g) => g.zones)
    .find(([v]) => v === id)![1];

// Offsets are cached per UTC hour, but these zones change at hh:30 UTC.
describe("T7.7 offset cache across a DST change", () => {
  it.each([
    // zone, warm the cache before the change, read after it, expected offset
    [
      "America/St_Johns",
      "2027-03-14T05:10:00Z",
      "2027-03-14T05:45:00Z",
      "UTC−02:30",
    ],
    [
      "Australia/Adelaide",
      "2027-04-03T16:10:00Z",
      "2027-04-03T16:45:00Z",
      "UTC+09:30",
    ],
  ])("%s shows the offset in force", (id, before, after, offset) => {
    label(before, id);
    expect(label(after, id)).toContain(offset);
  });
});
