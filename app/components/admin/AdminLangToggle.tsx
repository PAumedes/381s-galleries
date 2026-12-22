import { useState } from "react";
import { useRevalidator } from "react-router";

import {
  adminLangCookie,
  legacyAdminLangCookieExpiry,
  type Lang,
} from "../../i18n/lang";
import { useLang, useT } from "../../i18n/use-t";

const OPTIONS: { code: Lang; label: string }[] = [
  { code: "es", label: "ES" },
  { code: "en", label: "EN" },
];

function storeAdminLang(lang: Lang) {
  const secure = window.location.protocol === "https:";
  document.cookie = legacyAdminLangCookieExpiry(secure);
  document.cookie = adminLangCookie(lang, secure);
}

/**
 * Discreet ES / EN switch for the admin. The choice lives in the `admin_lang`
 * cookie (Path=/admin), which the server reads on every admin request (pages
 * and `.data` loads), so the next render is already in the new language.
 */
export function AdminLangToggle() {
  const lang = useLang();
  const t = useT();
  const revalidator = useRevalidator();
  // Optimistic choice while the loaders re-run in the new language.
  const [pending, setPending] = useState<Lang | null>(null);
  const busy = pending !== null;
  const shown = pending ?? lang;

  function pick(next: Lang) {
    if (busy || next === lang) return;
    setPending(next);
    storeAdminLang(next);
    void revalidator
      .revalidate()
      .catch(() => {
        /* the next navigation retries; the cookie is already set */
      })
      .finally(() => setPending(null));
  }

  return (
    <>
      <div
        role="group"
        aria-label={t("admin.lang.label")}
        className={`text-micro flex items-center gap-2 ${busy ? "animate-pulse motion-reduce:animate-none" : ""}`}
      >
        {OPTIONS.map(({ code, label }, i) => (
          <span key={code} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden="true">·</span>}
            <button
              type="button"
              lang={code}
              aria-pressed={code === shown}
              aria-disabled={busy}
              onClick={() => pick(code)}
              className={`aria-disabled:cursor-wait focus-visible:outline-ink focus-visible:outline-2 focus-visible:outline-offset-2 ${
                code === shown
                  ? "text-ink underline underline-offset-4"
                  : "text-grey-600 hover:text-ink"
              }`}
            >
              {label}
            </button>
          </span>
        ))}
      </div>
      {/* Sibling, not child: assistive tech ignores live regions inside aria-busy. */}
      <span role="status" className="sr-only">
        {busy ? t("admin.lang.changing") : ""}
      </span>
    </>
  );
}
