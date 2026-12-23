// The choices of the setup page's time zone <select>. Built on the server (the
// loader) so the browser renders exactly these labels: its own Intl data could
// differ and break hydration.
import type { Lang } from "../../i18n/lang";
import {
  AMERICAS,
  COUNTRIES,
  EUROPE,
  HOME,
  OTHER,
  type Name,
  type ZoneEntry,
} from "./timezone-list";

export type ZoneGroupKey = "current" | "home" | "americas" | "europe" | "other";

export interface ZoneGroup {
  key: ZoneGroupKey;
  /** [IANA id (the form value), human label]. */
  zones: [string, string][];
}

/**
 * Minutes east of UTC at `now`. Only day, hour and minute are asked for: a
 * formatter with fewer fields is several times cheaper to build than the full
 * one of `studio-time`, and the Workers Free CPU limit is 10 ms.
 */
function offsetMinutes(id: string, now: Date): number {
  const p: Record<string, number> = {};
  for (const x of new Intl.DateTimeFormat("en-US", {
    timeZone: id,
    hourCycle: "h23",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(now))
    p[x.type] = +x.value;
  let days = p.day - now.getUTCDate();
  if (Math.abs(days) > 1) days = -Math.sign(days); // across a month boundary
  return (
    days * 1440 +
    (p.hour - now.getUTCHours()) * 60 +
    (p.minute - now.getUTCMinutes())
  );
}

/** DST changes fall on the hour or at :30 / :45 UTC (St. John's, Adelaide). */
const CACHE_MS = 15 * 60 * 1000;

let cache: { slot: number; offsets: Map<string, number> } | undefined;
/** The offsets of the listed zones, kept for the quarter hour. */
function listedOffsets(now: Date): Map<string, number> {
  const slot = Math.floor(now.getTime() / CACHE_MS);
  if (cache?.slot !== slot)
    cache = {
      slot,
      offsets: new Map(
        [...HOME, ...AMERICAS, ...EUROPE, ...OTHER].map(([id]) => [
          id,
          offsetMinutes(id, now),
        ]),
      ),
    };
  return cache.offsets;
}

function utcOffset(minutes: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const abs = Math.abs(minutes);
  return `UTC${minutes < 0 ? "−" : "+"}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

const named = (name: Name, lang: Lang) =>
  typeof name === "string" ? name : name[lang === "es" ? 0 : 1];

function place([id, country, city]: ZoneEntry, lang: Lang): string {
  const name = city
    ? named(city, lang)
    : id.slice(id.lastIndexOf("/") + 1).replaceAll("_", " ");
  return country ? `${name} — ${named(COUNTRIES[country], lang)}` : name;
}

/**
 * The options in groups, labels like "(UTC−03:00) Buenos Aires — Argentina".
 * `current` (the stored zone) is always one of the values: outside the list
 * (aliases included) it gets a group of its own, first, spelled as stored.
 */
export function timezoneGroups(
  current: string,
  lang: Lang,
  now: Date = new Date(),
): ZoneGroup[] {
  const offsets = listedOffsets(now);
  const option = (id: string, name: string, minutes: number) =>
    [id, `(${utcOffset(minutes)}) ${name}`] as [string, string];
  const group = (key: ZoneGroupKey, entries: ZoneEntry[]): ZoneGroup => ({
    key,
    zones: entries.map((e) => option(e[0], place(e, lang), offsets.get(e[0])!)),
  });
  const byOffset = (entries: ZoneEntry[]) =>
    [...entries].sort(
      (a, b) =>
        offsets.get(a[0])! - offsets.get(b[0])! ||
        place(a, lang).localeCompare(place(b, lang), lang),
    );

  const groups = [
    group("home", HOME),
    group("americas", byOffset(AMERICAS)),
    group("europe", byOffset(EUROPE)),
    group("other", byOffset(OTHER)),
  ];
  if (!offsets.has(current))
    groups.unshift({
      key: "current",
      zones: [option(current, current, offsetMinutes(current, now))],
    });
  return groups;
}
