import { useState } from "react";

import { useT } from "../../i18n/use-t";
import { CLIENT_BTN } from "./clients/ui";
import { useCopyText } from "./use-copy-text";

/** Fixed length: the mask does not tell how long the PIN is. */
const MASK = "••••••";

function Reveal({ pin }: { pin: string }) {
  const t = useT();
  const [shown, setShown] = useState(false);
  const { copied, copy } = useCopyText(pin);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-small">{t("admin.pin.current")}</span>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-24 font-mono text-body break-all whitespace-pre-wrap">
          {shown ? pin : MASK}
        </span>
        <button
          type="button"
          data-compact
          className={CLIENT_BTN}
          onClick={() => setShown(!shown)}
        >
          {shown ? t("admin.pin.hide") : t("admin.pin.show")}
        </button>
        <button
          type="button"
          data-compact
          className={CLIENT_BTN}
          onClick={copy}
        >
          {t("admin.pin.copy")}
        </button>
      </div>
      <p role="status" className="text-small text-grey-700 min-h-5">
        {copied === "ok" && t("admin.pin.copied")}
        {copied === "fail" && t("admin.pin.copyFailed")}
      </p>
    </div>
  );
}

/** The PIN in force, masked. `pin` null = it exists but cannot be shown. */
export function CurrentPin({ pin }: { pin: string | null }) {
  const t = useT();
  if (!pin)
    return (
      <p className="text-small text-grey-600">{t("admin.pin.unavailable")}</p>
    );
  // A new PIN starts masked again.
  return <Reveal key={pin} pin={pin} />;
}
