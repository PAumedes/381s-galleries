import { Form } from "react-router";

import { useT } from "../../../i18n/use-t";
import type { HomeListing } from "../../../lib/server/admin-setup/home-listing";
import type { SetupActionData } from "./types";
import { btnPrimary, Feedback, Section } from "./ui";

export function HomeSection({
  listing,
  actionData,
  busy,
}: {
  listing: HomeListing;
  actionData: SetupActionData | undefined;
  busy: boolean;
}) {
  const t = useT();
  const { domain, listed } = listing;
  return (
    <Section title={t("admin.setup.section.home")} help="start-home">
      <Form method="post" className="flex flex-col gap-3">
        <input type="hidden" name="intent" value="homeListed" />
        <label className="text-body flex min-h-tap items-center gap-3">
          <input
            key={String(listed)}
            type="checkbox"
            name="listed"
            value="1"
            defaultChecked={listed}
            aria-describedby="home-listing-what"
            className="accent-ink size-5 shrink-0"
          />
          {t("admin.setup.home.label", { domain })}
        </label>
        <p id="home-listing-what" className="text-small text-grey-700">
          {t("admin.setup.home.what", { domain })}
        </p>
        <button type="submit" className={btnPrimary} disabled={busy}>
          {t("admin.setup.home.save")}
        </button>
      </Form>
      <Feedback data={actionData} intent="homeListed" />
    </Section>
  );
}
