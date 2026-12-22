// The choices of the setup page's time zone <select>. Built on the server (the
// loader) so the browser renders exactly these labels: its own Intl data could
// differ and break hydration.
import type { Lang } from "../../i18n/lang";
import { COUNTRY_ZONES, MODERN_ID } from "./timezone-countries";

export type ZoneGroupKey = "current" | "home" | "americas" | "europe" | "other";

export interface ZoneGroup {
  key: ZoneGroupKey;
  /** [IANA id (the form value), human label]. */
  zones: [string, string][];
}

/** Argentina and its neighbours, in the order they are offered. */
const HOME_COUNTRIES = ["AR", "UY", "CL", "PY", "BO", "BR"];
const HOME_FIRST = "America/Argentina/Buenos_Aires";

/** City names that differ from the id's last segment: [both languages] or [es, en]. */
const CITY: Record<string, string | [string, string]> = {
  Asuncion: "Asunción",
  Athens: ["Atenas", "Athens"],
  Berlin: ["Berlín", "Berlin"],
  Bogota: "Bogotá",
  Brussels: ["Bruselas", "Brussels"],
  Bucharest: ["Bucarest", "Bucharest"],
  Cairo: ["El Cairo", "Cairo"],
  Copenhagen: ["Copenhague", "Copenhagen"],
  Cordoba: "Córdoba",
  Dubai: ["Dubái", "Dubai"],
  Dublin: ["Dublín", "Dublin"],
  Havana: ["La Habana", "Havana"],
  Istanbul: ["Estambul", "Istanbul"],
  Jerusalem: ["Jerusalén", "Jerusalem"],
  Johannesburg: ["Johannesburgo", "Johannesburg"],
  Lisbon: ["Lisboa", "Lisbon"],
  London: ["Londres", "London"],
  Los_Angeles: ["Los Ángeles", "Los Angeles"],
  Mexico_City: ["Ciudad de México", "Mexico City"],
  Moscow: ["Moscú", "Moscow"],
  New_York: ["Nueva York", "New York"],
  Panama: ["Panamá", "Panama"],
  Paris: ["París", "Paris"],
  Prague: ["Praga", "Prague"],
  Rio_Gallegos: "Río Gallegos",
  Rome: ["Roma", "Rome"],
  Sao_Paulo: "São Paulo",
  Stockholm: ["Estocolmo", "Stockholm"],
  Sydney: ["Sídney", "Sydney"],
  Tokyo: ["Tokio", "Tokyo"],
  Tucuman: "Tucumán",
  Vienna: ["Viena", "Vienna"],
  Warsaw: ["Varsovia", "Warsaw"],
  Zurich: ["Zúrich", "Zurich"],
};

const countryOf = new Map(
  Object.entries(COUNTRY_ZONES).flatMap(([country, zones]) =>
    zones.split(" ").map((zone) => [zone, country] as const),
  ),
);

function cityName(id: string, lang: Lang): string {
  const last = id.slice(id.lastIndexOf("/") + 1);
  const name = CITY[last] ?? last.replaceAll("_", " ");
  return typeof name === "string" ? name : name[lang === "es" ? 0 : 1];
}

/** Minutes east of UTC at `now`. */
function offsetMinutes(id: string, now: Date): number {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: id,
    timeZoneName: "longOffset",
  })
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = /([+-])(\d\d):(\d\d)/.exec(name ?? "");
  return m ? (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +m[3]) : 0;
}

function utcOffset(minutes: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const abs = Math.abs(minutes);
  return `UTC${minutes < 0 ? "−" : "+"}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

interface Zone {
  id: string;
  offset: number;
}

let cache: { hour: number; zones: Zone[] } | undefined;
/** Every offered zone with its offset; kept for the hour (some 400 formatters). */
function listedZones(now: Date): Zone[] {
  const hour = Math.floor(now.getTime() / 3_600_000);
  if (cache?.hour !== hour) {
    const ids = new Set(
      [...Intl.supportedValuesOf("timeZone"), "UTC"].map(
        (z) => MODERN_ID[z] ?? z,
      ),
    );
    const zones = [...ids].map((id) => ({
      id,
      offset: offsetMinutes(id, now),
    }));
    cache = { hour, zones };
  }
  return cache.zones;
}

function groupOf(id: string): ZoneGroupKey {
  if (id.startsWith("Europe/")) return "europe";
  if (!id.startsWith("America/")) return "other";
  return HOME_COUNTRIES.includes(countryOf.get(id) ?? "") ? "home" : "americas";
}

/** Buenos Aires first, then by country as listed above. */
const homeRank = (id: string) =>
  id === HOME_FIRST ? -1 : HOME_COUNTRIES.indexOf(countryOf.get(id) as string);

/**
 * The options in groups, labels like "(UTC−03:00) Buenos Aires — Argentina".
 * `current` (the stored zone) is always one of the values, spelled as stored:
 * a legacy spelling takes the place of its current one; any other zone outside
 * the list gets a group of its own, first.
 */
export function timezoneGroups(
  current: string,
  lang: Lang,
  now: Date = new Date(),
): ZoneGroup[] {
  const zones = listedZones(now);
  const countries = new Intl.DisplayNames([lang], { type: "region" });
  const currentId = MODERN_ID[current] ?? current;
  const isListed = zones.some((z) => z.id === currentId);

  const label = ({ id, offset }: Zone) => {
    const country = countryOf.get(id);
    const place = id === "UTC" ? id : cityName(id, lang);
    return `(${utcOffset(offset)}) ${place}${country ? ` — ${countries.of(country)}` : ""}`;
  };
  const option = (z: Zone): [string, string] => [
    z.id === currentId ? current : z.id,
    label(z),
  ];
  const group = (
    key: ZoneGroupKey,
    order: (a: Zone, b: Zone) => number,
  ): ZoneGroup => ({
    key,
    zones: zones
      .filter((z) => groupOf(z.id) === key)
      .sort(order)
      .map(option),
  });
  const byCity = (a: Zone, b: Zone) =>
    cityName(a.id, lang).localeCompare(cityName(b.id, lang), lang);
  const byOffset = (a: Zone, b: Zone) => a.offset - b.offset || byCity(a, b);

  const groups = [
    group("home", (a, b) => homeRank(a.id) - homeRank(b.id) || byCity(a, b)),
    group("americas", byOffset),
    group("europe", byOffset),
    group("other", byOffset),
  ];
  if (!isListed)
    groups.unshift({
      key: "current",
      zones: [
        [current, `(${utcOffset(offsetMinutes(current, now))}) ${current}`],
      ],
    });
  return groups;
}
