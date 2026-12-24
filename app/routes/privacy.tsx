import { env } from "cloudflare:workers";
import { data } from "react-router";

import { PrivacyPage } from "../components/PrivacyPage";
import { getLang, langCookie } from "../i18n/lang";
import type { Route } from "./+types/privacy";
import { makeT } from "../i18n/t";
import { platformMeta } from "../lib/og";
import { apexContext } from "../lib/server/context";
import { NOSNIFF, PRIVATE_NO_STORE } from "../lib/server/http";

const SECURITY_HEADERS = {
  "Cache-Control": PRIVATE_NO_STORE,
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  ...NOSNIFF,
};

const TITLE = "Privacidad / Privacy";

export function meta({ loaderData, matches }: Route.MetaArgs) {
  const base = loaderData?.platform;
  if (!base) return [{ title: TITLE }];
  const { lang, messages } = matches[0].loaderData!;
  return platformMeta({
    base,
    path: "/privacy",
    title: `${TITLE} · ${base}`,
    description: makeT(lang, messages)("privacy.platform.who.body", {
      domain: base,
    }),
  });
}

export function loader({ request, context }: Route.LoaderArgs) {
  const headers = new Headers(SECURITY_HEADERS);
  if (new URL(request.url).searchParams.has("lang"))
    headers.append("Set-Cookie", langCookie(getLang(request)));
  const apex = context.get(apexContext);
  // The platform page names no studio and no studio's contact address.
  const page: { contactEmail: string | null; platform?: string } = apex
    ? { contactEmail: null, platform: apex }
    : { contactEmail: env.PUBLIC_CONTACT_EMAIL?.trim() || null };
  return data(page, { headers });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  const h = new Headers(SECURITY_HEADERS);
  for (const c of loaderHeaders.getSetCookie()) h.append("Set-Cookie", c);
  return h;
}

export default function Privacy({ loaderData }: Route.ComponentProps) {
  return <PrivacyPage {...loaderData} />;
}
