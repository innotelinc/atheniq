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
export const SSO_PEER_HEADER = "x-peer-address";

/** Is this deployment allowed to believe the proxy's identity headers? */
export function ssoEnabled(): boolean {
  return process.env.AUTH_SSO_TRUST_PROXY === "1";
}

/**
 * Addresses allowed to speak for the proxy: loopback, plus anything the
 * deployment adds in AUTH_SSO_PROXY_ADDRS for a proxy on another host.
 */
function trustedPeers(): string[] {
  const extra = (process.env.AUTH_SSO_PROXY_ADDRS || "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1", ...extra];
}

/** Is `peer` one of the allowlisted addresses, or inside one of their subnets? */
function peerMatches(peer: string, allowed: string): boolean {
  if (peer === allowed) return true;
  const [subnet, bits] = allowed.split("/");
  if (bits === undefined) return false;
  const width = Number(bits);
  if (!Number.isInteger(width) || width < 0 || width > 32) return false;

  const toLong = (address: string): number | null => {
    const parts = address.replace(/^::ffff:/, "").split(".");
    if (parts.length !== 4) return null;
    const octets = parts.map(Number);
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
    return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  };

  const [left, right] = [toLong(peer), toLong(subnet)];
  if (left === null || right === null) return false;
  const mask = width === 0 ? 0 : (0xffffffff << (32 - width)) >>> 0;
  return (left & mask) === (right & mask);
}

/**
 * Did this request reach us from the proxy itself?
 *
 * The address comes from server.mjs, which stamps the TCP peer on every
 * request and overwrites whatever the caller sent. Under plain `next start`
 * the header is absent, so the answer is no — a deployment that wants SSO runs
 * the wrapper, which is what `npm run start` does.
 */
export function ssoPeerAllowed(request: Request): boolean {
  const peer = (request.headers.get(SSO_PEER_HEADER) || "").trim();
  return peer !== "" && trustedPeers().some((allowed) => peerMatches(peer, allowed));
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

/**
 * Display names and group claims come from outside; keep them printable and
 * short so they cannot inject a line into the audit trail or a mail header.
 * oauth2-proxy forwards the claim as the identity provider wrote it, which for
 * some providers is a JSON array rather than a comma-separated list.
 */
function clean(value: string, limit = 120): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
}

function parseGroups(raw: string): string[] {
  const text = raw.trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed.filter((group): group is string => typeof group === "string").map((group) => clean(group)).filter(Boolean);
      }
    } catch {
      // Not JSON after all; fall through to the list form.
    }
  }
  return text
    .split(",")
    .map((group) => clean(group))
    .filter(Boolean);
}

export function ssoIdentity(headers: Headers): SsoIdentity {
  const email = (headers.get(SSO_EMAIL_HEADER) || "").trim().toLowerCase().slice(0, 200);
  const name = clean(headers.get(SSO_USER_HEADER) || "", 80);
  const groups = parseGroups(headers.get(SSO_GROUPS_HEADER) || "");
  return { email, name, groups };
}

/** No configured group means any authenticated identity is enough. */
export function ssoGroupAllowed(groups: string[]): boolean {
  const required = ssoRequiredGroup();
  return !required || groups.includes(required);
}
