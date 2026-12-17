import { useT } from "../../i18n/use-t";

/**
 * "Galerías 3 / 10" and, when the sync left Drive folders out because the cap
 * was reached, a clear message. Read-only: the owner of the platform sets the cap.
 */
export function GalleryCapNotice({
  usage,
  capped = 0,
}: {
  usage: { count: number; max: number | null } | undefined;
  capped?: number;
}) {
  const t = useT();
  if (!usage) return null;
  const { count, max } = usage;
  return (
    <div className="flex flex-col gap-2">
      <p data-testid="gallery-usage" className="text-small text-grey-700">
        {max === null
          ? t("admin.cap.usageUnlimited", { count })
          : t("admin.cap.usage", { count, max })}
      </p>
      {capped > 0 && max !== null && (
        <p
          role="status"
          data-testid="gallery-capped"
          className="border-ink border p-3 text-small"
        >
          {t("admin.cap.blocked", { count: capped, max })}
        </p>
      )}
    </div>
  );
}
