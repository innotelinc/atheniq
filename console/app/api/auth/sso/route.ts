import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { SESSION_COOKIE, SESSION_TTL_SECONDS, issueSession, requestOrigin, safeNext } from "@/lib/session";
import { getDb, logAuthEvent, mutate, nowIso } from "@/lib/store";
import { openLoginSession } from "@/lib/login-sessions";
import { notifyNewSource } from "@/lib/alerts";
import { requestSource } from "@/lib/request-source";
import { describeDomains, emailAllowed } from "@/lib/email-policy";
import { ssoEnabled, ssoGroupAllowed, ssoIdentity, ssoPeerAllowed, ssoRequiredGroup } from "@/lib/sso";
import type { Staff } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Turn an identity the edge proxy already authenticated into a console session.
 *
 * The browser reached this route only after the proxy in front of the app
 * completed the Authentik flow, so the work here is authorisation, not
 * authentication: is there a staff account with this address, is it on a
 * registered domain, and does it carry the configured group? Anything unanswered
 * is refused and logged, and the person lands back on the sign-in page with a
 * reason rather than in a half-session.
 */
export async function GET(request: Request) {
  // Redirect against the origin this console is published at when it is
  // configured, so a forged x-forwarded-host cannot turn the bounce into an
  // open redirect. requestOrigin is the fallback for local development.
  const origin = (process.env.CONSOLE_ORIGIN || "").replace(/\/+$/, "") || requestOrigin(request);
  const url = new URL(request.url);
  const next = safeNext(url.searchParams.get("next") || "/");
  const bounce = (reason: string) =>
    NextResponse.redirect(new URL(`/login?error=${reason}&next=${encodeURIComponent(next)}`, origin), 303);

  // Refuse before reading any identity: a caller that is not the proxy cannot
  // make us believe the headers it typed (see server.mjs and ssoPeerAllowed).
  if (ssoEnabled() && !ssoPeerAllowed(request)) {
    return bounce("sso-peer");
  }

  if (!ssoEnabled()) {
    // Reached by hand on a deployment that does not trust the proxy.
    return bounce("sso-disabled");
  }

  const identity = ssoIdentity(request.headers);
  const source = requestSource(request);

  if (!identity.email) {
    return bounce("sso-no-identity");
  }

  const db = getDb();
  const member: Staff | undefined = db.staff.find(
    (person) => person.email.toLowerCase() === identity.email && !person.disabled,
  );

  if (!member) {
    await mutate((store) =>
      logAuthEvent(
        store,
        identity.email,
        "unknown_account",
        "Single sign-on identity has no staff account in this console.",
        source,
      ),
    );
    return bounce("sso-unknown");
  }

  if (!ssoGroupAllowed(identity.groups)) {
    const detail = `Single sign-on identity is not in the required group (${ssoRequiredGroup() || "none"}).`;
    await mutate((store) => logAuthEvent(store, member.email, "sso_refused", detail, source));
    return bounce("sso-group");
  }

  const allowedDomains = db.settings.auth.allowedDomains;
  if (!emailAllowed(member.email, allowedDomains)) {
    const message = `Sign-in is limited to registered domains: ${describeDomains(allowedDomains)}.`;
    await mutate((store) => logAuthEvent(store, member.email, "blocked_domain", message, source));
    return bounce("domain");
  }

  const name = identity.name ? ` (${identity.name})` : "";
  await mutate((store) => {
    const record = store.staff.find((person) => person.id === member.id);
    if (record) record.lastLoginAt = nowIso();
    logAuthEvent(store, member.email, "success", `Single sign-on through the edge proxy${name}.`, source);
  });

  const session = await mutate((store) => openLoginSession(store, member.id, source));
  const jar = await cookies();
  jar.set(SESSION_COOKIE, await issueSession(member.id, session.sid), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });

  if (session.newSource) notifyNewSource(member, source);

  return NextResponse.redirect(new URL(next, origin), 303);
}
