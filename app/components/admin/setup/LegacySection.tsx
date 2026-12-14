import { useEffect } from "react";
import { useFetcher } from "react-router";

import { useT } from "../../../i18n/use-t";
import type { SetupActionData } from "./types";
import { btn, Feedback, Section } from "./ui";

type Legacy = NonNullable<SetupActionData["legacy"]>;
const INTENTS = ["r2Copy", "r2DeleteLegacy"];
const intentOf = (phase: Legacy["phase"]) =>
  phase === "copy" ? "r2Copy" : "r2DeleteLegacy";

/** Fields that carry a page's progress to the next request (also works without scripts). */
function Resume({ legacy }: { legacy: Legacy }) {
  return (
    <>
      <input type="hidden" name="intent" value={intentOf(legacy.phase)} />
      {legacy.phase === "delete" && (
        <input type="hidden" name="confirm" value="1" />
      )}
      {legacy.cursor && (
        <input type="hidden" name="cursor" value={legacy.cursor} />
      )}
      <input
        type="hidden"
        name="totals"
        value={JSON.stringify(legacy.totals)}
      />
    </>
  );
}

/**
 * Tenant #1 only (T7.3): "copy the files saved before the per-studio folders" and
 * "delete the old ones that have a copy". Every request handles one bounded page;
 * plain forms carry the cursor, and with scripts the next page is posted
 * automatically until the walk ends.
 */
export function LegacySection({
  actionData,
}: {
  actionData: SetupActionData | undefined;
}) {
  const t = useT();
  const fetcher = useFetcher<SetupActionData>();
  const own = (d: SetupActionData | undefined) =>
    d && INTENTS.includes(d.intent) ? d : undefined;
  const data = own(fetcher.data) ?? own(actionData);
  const legacy = data?.legacy;
  const running = !!data?.ok && !!legacy && legacy.cursor !== null;
  const idle = fetcher.state === "idle";

  useEffect(() => {
    if (!legacy || !running || !idle) return;
    const body: Record<string, string> = {
      intent: intentOf(legacy.phase),
      cursor: legacy.cursor ?? "",
      totals: JSON.stringify(legacy.totals),
    };
    if (legacy.phase === "delete") body.confirm = "1";
    void fetcher.submit(body, { method: "post" });
  }, [data, legacy, running, idle]); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = legacy?.totals;
  const finished = !!legacy?.done && !!totals;
  return (
    <Section title={t("admin.setup.section.legacy")}>
      <p className="text-small text-grey-600">{t("admin.setup.legacy.note")}</p>

      {running && legacy && totals && (
        <fetcher.Form method="post" className="flex flex-col gap-2">
          <Resume legacy={legacy} />
          <p role="status" className="text-small text-grey-700">
            {legacy.phase === "copy"
              ? t("admin.setup.legacy.copyProgress", { ...totals })
              : t("admin.setup.legacy.deleteProgress", { ...totals })}
          </p>
          <div>
            <button type="submit" className={btn} disabled={!idle}>
              {t(
                legacy.phase === "copy"
                  ? "admin.setup.legacy.continueCopy"
                  : "admin.setup.legacy.continueDelete",
              )}
            </button>
          </div>
        </fetcher.Form>
      )}

      {!data?.ok && legacy && !legacy.done && (
        <fetcher.Form method="post">
          <Resume legacy={legacy} />
          <button type="submit" className={btn} disabled={!idle}>
            {t(
              legacy.phase === "copy"
                ? "admin.setup.legacy.continueCopy"
                : "admin.setup.legacy.continueDelete",
            )}
          </button>
        </fetcher.Form>
      )}

      {finished && legacy.phase === "copy" && (
        <p role="status" className="text-small text-grey-700">
          {t("admin.setup.legacy.copyDone", { ...totals })}{" "}
          {totals.failed > 0 &&
            t("admin.setup.legacy.copyPending", { ...totals })}
        </p>
      )}
      {finished && legacy.phase === "delete" && (
        <p role="status" className="text-small text-grey-700">
          {t("admin.setup.legacy.deleteDone", { ...totals })}
        </p>
      )}

      {!running && (
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="r2Copy" />
          <button type="submit" className={btn} disabled={!idle}>
            {t("admin.setup.legacy.copy")}
          </button>
        </fetcher.Form>
      )}

      {!running && (
        <fetcher.Form method="post" className="flex flex-col gap-2">
          <input type="hidden" name="intent" value="r2DeleteLegacy" />
          <label className="flex items-start gap-2 text-small">
            <input type="checkbox" name="confirm" value="1" required />
            {t("admin.setup.legacy.confirm")}
          </label>
          <div>
            <button type="submit" className={btn} disabled={!idle}>
              {t("admin.setup.legacy.delete")}
            </button>
          </div>
        </fetcher.Form>
      )}
      {data && !data.ok && <Feedback data={data} intent={data.intent} />}
    </Section>
  );
}
