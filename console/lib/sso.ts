/**
 * Single sign-on through the oauth2-proxy that fronts this console.
 *
 * The proxy signs the visitor in at Authentik and forwards who they are as
 * `X-Auth-Request-*` headers. The console never parses a token: it trusts those
 * headers only when `AUTH_SSO_TRUST_PROXY=1`, which belongs on a host where this
 * app listens on loopback and the proxy is the only way in. Anywhere the port is
 * reachable directly, the flag stays off and the headers are ignored — a caller
 * could otherwise type one and be anyone.
 *
 * An SSO sign-in ends up as an ordinary console session: the registry, the
 * per-address cap, the "new source" alert and the audit trail all apply, and an
 * identity with no staff account is refused rather than provisioned, so the
 * roster stays the source of truth. Password, passkey and authenticator sign-in
 * keep working beside it.
 *
 * How strong that sign-in is belongs to Authentik: attach an MFA policy to the
 * application if staff must present a second factor before the proxy will
 * forward them.
 */

export const SSO_EMAIL_HEADER = "x-auth-request-email";
export const SSO_USER_HEADER = "x-auth-request-user";
export const SSO_GROUPS_HEADER = "x-auth-request-groups";

/** Is this deployment allowed to believe the proxy's identity headers? */
export function ssoEnabled(): boolean {
  return process.env.AUTH_SSO_TRUST_PROXY === "1";
}

/** Group an SSO identity must carry, when the deployment names one. */
export function ssoRequiredGroup(): string {
  return (process.env.AUTH_SSO_GROUP || "").trim();
}

export interface SsoIdentity {
  /** Lower-cased address the proxy authenticated, or "" when it passed none. */
  email: string;
  /** Display name the proxy reported, when it reports one. */
  name: string;
  /** Groups Authentik put the person in, from the proxy's group claim. */
  groups: string[];
}

export function ssoIdentity(headers: Headers): SsoIdentity {
  const email = (headers.get(SSO_EMAIL_HEADER) || "").trim().toLowerCase();
  const name = (headers.get(SSO_USER_HEADER) || "").trim();
  const groups = (headers.get(SSO_GROUPS_HEADER) || "")
    .split(",")
    .map((group) => group.trim())
    .filter(Boolean);
  return { email, name, groups };
}

/** No configured group means any authenticated identity is enough. */
export function ssoGroupAllowed(groups: string[]): boolean {
  const required = ssoRequiredGroup();
  return !required || groups.includes(required);
}
