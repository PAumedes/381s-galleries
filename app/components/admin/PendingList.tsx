import { useT } from "../../i18n/use-t";

/**
 * The list area while new filters load: dimmed and busy, with a spinner and
 * "Cargando…" over it. The live region is always mounted (so it is announced)
 * and is a sibling of the busy box: assistive tech ignores it inside one.
 */
export function PendingList({
  pending,
  children,
}: {
  pending: boolean;
  children: React.ReactNode;
}) {
  const t = useT();
  return (
    <div className="relative">
      <div
        role="status"
        className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center"
      >
        {pending && (
          <span className="bg-paper border-ink text-small flex items-center gap-2 border px-3 py-2">
            <span
              data-spinner
              aria-hidden="true"
              className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
            />
            {t("admin.list.loading")}
          </span>
        )}
      </div>
      <div
        aria-busy={pending || undefined}
        className={`duration-base transition-opacity motion-reduce:transition-none ${pending ? "opacity-50" : ""}`}
      >
        {children}
      </div>
    </div>
  );
}
