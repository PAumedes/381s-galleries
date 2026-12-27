import type { ListedStudio } from "../lib/server/platform-home";
import { useT } from "../i18n/use-t";
import { LanguageToggle } from "./LanguageToggle";
import { SiteFooter } from "./SiteFooter";

/** Homepage of the platform apex (T7.12): mobile first, no sign-up, no contact. */
export function PlatformHome({
  base,
  studios,
}: {
  base: string;
  studios: ListedStudio[];
}) {
  const t = useT();
  return (
    <main className="bg-paper text-ink mx-auto flex min-h-dvh w-full max-w-md flex-col items-center gap-10 px-6 py-16 text-center">
      <header className="flex flex-col gap-3">
        <h1 className="text-title">{base}</h1>
        <p className="text-body text-grey-600">{t("platform.tagline")}</p>
      </header>
      {studios.length > 0 && (
        <ul
          aria-label={t("platform.studios")}
          className="border-grey-200 divide-grey-200 w-full divide-y border-y"
        >
          {studios.map((s) => (
            <li key={s.url}>
              <a
                href={s.url}
                // Studio pages are not for search engines.
                rel="nofollow"
                className="flex min-h-tap items-center justify-center gap-4 py-4 underline-offset-4 hover:underline"
              >
                {s.logo && (
                  <img
                    src={s.logo}
                    alt=""
                    className="h-10 w-20 shrink-0 object-contain"
                  />
                )}
                <span className="text-body min-w-0 break-words">{s.name}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      <p className="text-small text-grey-600">{t("platform.clients")}</p>
      <footer className="mt-auto flex flex-col items-center gap-4">
        <SiteFooter />
        <LanguageToggle className="text-grey-600" />
      </footer>
    </main>
  );
}
