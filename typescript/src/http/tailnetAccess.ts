/**
 * Who may use a loopback-bound Jarvis through Tailscale Serve (owner request,
 * 5 Dec 2026; #306).
 *
 * On a loopback bind the HUD and its buttons need no token, because only this
 * machine can connect. Tailscale Serve breaks that assumption: it proxies
 * `https://<host>.ts.net:<port>` to 127.0.0.1, so a request from any device on
 * the tailnet, or from the public internet if Funnel is ever turned on, also
 * arrives from loopback.
 *
 * Serve marks what it proxies (X-Forwarded-For, X-Forwarded-Host,
 * Tailscale-Headers-Info) and adds the requester's verified identity
 * (Tailscale-User-Login). Serve removes any identity header a client sends
 * itself, so the login cannot be spoofed through it (probed live on this host,
 * 5 Dec 2026). Funnel traffic and tagged devices carry no identity.
 *
 * Policy: a request that does not look proxied is local and unchanged. A
 * proxied request must carry a Tailscale login, so anonymous traffic is refused
 * (Funnel, tagged devices, any other proxy). When JARVIS_TAILNET_OWNER_LOGINS is
 * set, the login must also be one of those.
 */

export const TAILNET_OWNER_LOGINS_ENV = "JARVIS_TAILNET_OWNER_LOGINS";

const PROXY_MARKERS = [
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
  "tailscale-headers-info",
  "tailscale-user-login",
  "tailscale-user-name",
] as const;

export type TailnetDecision =
  | { allowed: true; via: "local" }
  | { allowed: true; via: "tailnet"; login: string }
  | { allowed: false; reason: "anonymous-proxied" | "not-owner" };

type Headers = Record<string, string | string[] | undefined>;

function single(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value.length === 1 ? value[0] : undefined;
  return value;
}

export function evaluateTailnetRequest(
  headers: Headers,
  ownerLogins: ReadonlySet<string> | null,
): TailnetDecision {
  const proxied = PROXY_MARKERS.some((name) => headers[name] !== undefined);
  if (!proxied) return { allowed: true, via: "local" };
  const login = single(headers["tailscale-user-login"])?.trim().toLowerCase();
  // A repeated header arrives joined with ", "; a real login never has a comma or space.
  if (!login || /[\s,]/.test(login)) return { allowed: false, reason: "anonymous-proxied" };
  if (ownerLogins !== null && !ownerLogins.has(login)) {
    return { allowed: false, reason: "not-owner" };
  }
  return { allowed: true, via: "tailnet", login };
}

/** Comma-separated logins, e.g. "benny3840@github"; unset or blank means any tailnet login. */
export function tailnetOwnerLoginsFromEnv(env = process.env): ReadonlySet<string> | null {
  const raw = env[TAILNET_OWNER_LOGINS_ENV];
  if (!raw?.trim()) return null;
  const logins = raw
    .split(",")
    .map((login) => login.trim().toLowerCase())
    .filter(Boolean);
  return logins.length ? new Set(logins) : null;
}
