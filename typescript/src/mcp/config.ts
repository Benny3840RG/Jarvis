import { isIP } from "node:net";

export const MCP_BACKEND_DEADLINE_MIN_MS = 1;
export const MCP_BACKEND_DEADLINE_MAX_MS = 120_000;
export const MCP_BACKEND_DEADLINE_DEFAULT_MS = 30_000;

export type JarvisApiConfig = {
  baseUrl: URL;
  serviceToken: string;
  /** Overrides the default MCP-to-HTTP deadline. Omitted values use the default. */
  backendDeadlineMs?: number;
};

/**
 * Who may call the MCP endpoint. `bearer` (the default) requires
 * `Authorization: Bearer <token>` on every MCP method request. `none` is an
 * explicit opt-out (`JARVIS_MCP_AUTH=none`) for the private ChatGPT preview.
 */
export type McpInboundAuth = { kind: "bearer"; token: string } | { kind: "none" };

export const MCP_BEARER_TOKEN_MIN_LENGTH = 32;

/**
 * Which slice of the declared MCP surface a deployment exposes. `full` is every
 * declared tool; `read-only` is only tools whose every operation is a GET.
 * Either is narrowed further by `capabilities`.
 */
export type McpToolProfile = "full" | "read-only";

export type JarvisMcpConfig = {
  host: string;
  port: number;
  inboundAuth: McpInboundAuth;
  allowedOrigins?: readonly string[];
  /**
   * The deployment's static MCP capability ceiling: the tools a session may
   * invoke. Unset means the whole declared surface (behaviour unchanged); a set
   * value only narrows it. Validated against the declared surface when resolved
   * into a guard (`resolveMcpCapabilityGrant`).
   */
  capabilities?: readonly string[];
  /** Unset means `full`. `resolveJarvisMcpConfig` always sets it. */
  toolProfile?: McpToolProfile;
  api: JarvisApiConfig;
};

function requiredSecret(value: string | undefined, field: string): string {
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`${field} is required for the NOLAN MCP preview.`);
  }
  if (/\s/.test(value)) throw new Error(`${field} must not contain whitespace.`);
  return value;
}

function optionalText(value: string | undefined): string | undefined {
  const cleaned = value?.trim();
  return cleaned ? cleaned : undefined;
}

function parseAllowedOrigins(value: string | undefined): string[] {
  const raw = optionalText(value);
  if (raw === undefined) return [];
  const origins = [
    ...new Set(
      raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  for (const origin of origins) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error("JARVIS_MCP_ALLOWED_ORIGINS must contain valid HTTP(S) origins.");
    }
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error("JARVIS_MCP_ALLOWED_ORIGINS must contain valid HTTP(S) origins.");
    }
  }
  return origins;
}

function parsePort(value: string | undefined): number {
  const raw = optionalText(value) ?? "8787";
  if (!/^\d+$/.test(raw)) {
    throw new Error("JARVIS_MCP_PORT must be an integer between 1 and 65535.");
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("JARVIS_MCP_PORT must be an integer between 1 and 65535.");
  }
  return port;
}

function validHost(host: string): boolean {
  if (isIP(host) !== 0 || host === "localhost") return true;
  return (
    host.length <= 253 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host) &&
    !host.includes("..")
  );
}

function normalizedHost(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host.toLowerCase();
}

function isLoopbackHost(host: string): boolean {
  const normalized = normalizedHost(host);
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

function resolveHost(env: NodeJS.ProcessEnv): string {
  const host = optionalText(env.JARVIS_MCP_HOST) ?? "127.0.0.1";
  if (!validHost(host)) throw new Error("JARVIS_MCP_HOST must be a valid IP address or hostname.");
  if (!isLoopbackHost(host)) {
    throw new Error(
      "Remote MCP exposure is disabled until the approved OAuth 2.1, TLS, and deployment boundary exists.",
    );
  }
  return host;
}

export function resolveMcpBackendDeadlineMs(value: number | undefined): number {
  if (value === undefined) return MCP_BACKEND_DEADLINE_DEFAULT_MS;
  if (
    !Number.isSafeInteger(value) ||
    value < MCP_BACKEND_DEADLINE_MIN_MS ||
    value > MCP_BACKEND_DEADLINE_MAX_MS
  ) {
    throw new Error(
      `MCP backend deadline must be an integer between ${MCP_BACKEND_DEADLINE_MIN_MS} and ${MCP_BACKEND_DEADLINE_MAX_MS} milliseconds.`,
    );
  }
  return value;
}

function parseBackendDeadline(value: string | undefined): number | undefined {
  const raw = optionalText(value);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `JARVIS_MCP_BACKEND_DEADLINE_MS must be an integer between ${MCP_BACKEND_DEADLINE_MIN_MS} and ${MCP_BACKEND_DEADLINE_MAX_MS}.`,
    );
  }
  const deadline = Number(raw);
  try {
    resolveMcpBackendDeadlineMs(deadline);
  } catch {
    throw new Error(
      `JARVIS_MCP_BACKEND_DEADLINE_MS must be an integer between ${MCP_BACKEND_DEADLINE_MIN_MS} and ${MCP_BACKEND_DEADLINE_MAX_MS}.`,
    );
  }
  return deadline;
}

function resolveApiBaseUrl(env: NodeJS.ProcessEnv): URL {
  const fallbackPort = optionalText(env.JARVIS_HTTP_PORT) ?? "3000";
  const raw = optionalText(env.JARVIS_API_BASE_URL) ?? `http://127.0.0.1:${fallbackPort}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("JARVIS_API_BASE_URL must be a valid absolute HTTP or HTTPS URL.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("JARVIS_API_BASE_URL must use HTTP or HTTPS.");
  }
  if (url.username || url.password) {
    throw new Error("JARVIS_API_BASE_URL must not include embedded credentials.");
  }
  if (!isLoopbackHost(url.hostname)) {
    throw new Error(
      "Remote NOLAN API access is disabled until the approved OAuth 2.1, TLS, and deployment boundary exists.",
    );
  }
  url.pathname = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
  url.search = "";
  url.hash = "";
  return url;
}

/**
 * Parse `JARVIS_MCP_CAPABILITIES` (a comma-separated tool allowlist) into a
 * deduped list, or `undefined` when unset (the whole surface is granted).
 * Membership against the declared surface is validated later by
 * `resolveMcpCapabilityGrant`.
 */
function parseCapabilities(value: string | undefined): readonly string[] | undefined {
  const raw = optionalText(value);
  if (raw === undefined) return undefined;
  return [
    ...new Set(
      raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function parseToolProfile(value: string | undefined): McpToolProfile {
  const profile = optionalText(value)?.toLowerCase() ?? "full";
  if (profile === "full" || profile === "read-only") return profile;
  throw new Error("JARVIS_MCP_PROFILE must be full or read-only.");
}

export function resolveJarvisMcpConfig(env: NodeJS.ProcessEnv = process.env): JarvisMcpConfig {
  return {
    host: resolveHost(env),
    port: parsePort(env.JARVIS_MCP_PORT),
    allowedOrigins: parseAllowedOrigins(env.JARVIS_MCP_ALLOWED_ORIGINS),
    capabilities: parseCapabilities(env.JARVIS_MCP_CAPABILITIES),
    toolProfile: parseToolProfile(env.JARVIS_MCP_PROFILE),
    api: resolveJarvisApiConfig(env),
    // Resolved after the API config so a missing service token is reported first.
    inboundAuth: resolveMcpInboundAuth(env),
  };
}

function resolveMcpInboundAuth(env: NodeJS.ProcessEnv): McpInboundAuth {
  const mode = optionalText(env.JARVIS_MCP_AUTH)?.toLowerCase() ?? "bearer";
  const token = env.JARVIS_MCP_BEARER_TOKEN;
  const tokenSet = token !== undefined && token.trim().length > 0;
  if (mode === "none") {
    if (tokenSet) {
      throw new Error(
        "JARVIS_MCP_AUTH=none cannot be combined with JARVIS_MCP_BEARER_TOKEN. Remove one of them.",
      );
    }
    return { kind: "none" };
  }
  if (mode !== "bearer") throw new Error("JARVIS_MCP_AUTH must be bearer or none.");
  if (!tokenSet) {
    throw new Error(
      "JARVIS_MCP_BEARER_TOKEN is required for the NOLAN MCP preview (or set JARVIS_MCP_AUTH=none to opt out).",
    );
  }
  if (/\s/.test(token)) throw new Error("JARVIS_MCP_BEARER_TOKEN must not contain whitespace.");
  if (token.length < MCP_BEARER_TOKEN_MIN_LENGTH) {
    throw new Error(
      `JARVIS_MCP_BEARER_TOKEN must be at least ${MCP_BEARER_TOKEN_MIN_LENGTH} characters.`,
    );
  }
  if (token === env.JARVIS_SERVICE_TOKEN) {
    throw new Error("JARVIS_MCP_BEARER_TOKEN must be different from JARVIS_SERVICE_TOKEN.");
  }
  return { kind: "bearer", token };
}

/**
 * The loopback Jarvis HTTP API connection used by the MCP adapter and by local
 * one-shot runners (for example `npm run telegram:brief`). Same rules either way:
 * loopback only, no embedded credentials, service token required.
 */
export function resolveJarvisApiConfig(env: NodeJS.ProcessEnv = process.env): JarvisApiConfig {
  return {
    baseUrl: resolveApiBaseUrl(env),
    serviceToken: requiredSecret(env.JARVIS_SERVICE_TOKEN, "JARVIS_SERVICE_TOKEN"),
    backendDeadlineMs: parseBackendDeadline(env.JARVIS_MCP_BACKEND_DEADLINE_MS),
  };
}
