import { readFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";

import type { HudNetworkTelemetry } from "../mcp/jarvisApiClient.js";

export type { HudNetworkTelemetry };

/** Network readings are cheap; this keeps HUD refreshes from re-probing every few seconds. */
export const NETWORK_TELEMETRY_TTL_MS = 15_000;
const CONNECT_TIMEOUT_MS = 2_000;
/** A public anycast resolver on 443: answers fast from anywhere, needs no DNS. */
const INTERNET_PROBE = { host: "1.1.1.1", port: 443 };

export type NetworkTelemetryDeps = {
  readText: (file: string) => Promise<string>;
  interfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  /** Milliseconds to open a TCP connection, or null if it failed or timed out. */
  connectMs: (host: string, port: number) => Promise<number | null>;
  convexUrl: string | undefined;
  now: () => Date;
};

export function tcpConnectMs(
  host: string,
  port: number,
  timeoutMs = CONNECT_TIMEOUT_MS,
): Promise<number | null> {
  return new Promise((resolve) => {
    const started = performance.now();
    const socket = net.connect({ host, port });
    const finish = (value: number | null) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(null));
    socket.once("connect", () => finish(Math.max(1, Math.round(performance.now() - started))));
    socket.once("error", () => finish(null));
  });
}

export const nodeNetworkTelemetryDeps = (
  convexUrl = process.env.CONVEX_URL,
): NetworkTelemetryDeps => ({
  readText: (file) => readFile(file, "utf8"),
  interfaces: () => os.networkInterfaces(),
  connectMs: (host, port) => tcpConnectMs(host, port),
  convexUrl,
  now: () => new Date(),
});

async function optionalText(deps: NetworkTelemetryDeps, file: string): Promise<string | null> {
  try {
    return await deps.readText(file);
  } catch {
    return null;
  }
}

/** /proc/net/route stores IPv4 addresses as little-endian hex. */
function hexToIpv4(hex: string): string {
  const bytes = hex.match(/../g) ?? [];
  return bytes
    .reverse()
    .map((byte) => String(parseInt(byte, 16)))
    .join(".");
}

export function parseDefaultRoute(table: string): { iface: string; gateway: string } | null {
  for (const line of table.split("\n").slice(1)) {
    const [iface, destination, gateway] = line.trim().split(/\s+/);
    if (iface && destination === "00000000" && gateway && /^[0-9A-F]{8}$/i.test(gateway)) {
      return { iface, gateway: hexToIpv4(gateway) };
    }
  }
  return null;
}

/** /proc/net/wireless link quality is out of 70 on Linux drivers. */
export function parseWireless(
  table: string,
  iface: string,
): { qualityPercent: number; signalDbm: number } | null {
  for (const line of table.split("\n")) {
    const match = line.match(/^\s*([^:\s]+):\s+\S+\s+(-?[\d.]+)\.?\s+(-?[\d.]+)\.?/);
    if (match && match[1] === iface) {
      const quality = Number(match[2]);
      const level = Number(match[3]);
      if (!Number.isFinite(quality) || !Number.isFinite(level)) return null;
      return {
        qualityPercent: Math.max(0, Math.min(100, Math.round((quality / 70) * 100))),
        signalDbm: Math.round(level),
      };
    }
  }
  return null;
}

function ipv4Of(deps: NetworkTelemetryDeps, iface: string): string | null {
  const entries = deps.interfaces()[iface] ?? [];
  return entries.find((entry) => entry.family === "IPv4" && !entry.internal)?.address ?? null;
}

function convexHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

export async function readNetworkTelemetry(
  deps: NetworkTelemetryDeps,
): Promise<HudNetworkTelemetry> {
  const [routes, wireless] = await Promise.all([
    optionalText(deps, "/proc/net/route"),
    optionalText(deps, "/proc/net/wireless"),
  ]);
  const route = routes ? parseDefaultRoute(routes) : null;
  const host = convexHost(deps.convexUrl);
  const [internetMs, convexMs] = await Promise.all([
    deps.connectMs(INTERNET_PROBE.host, INTERNET_PROBE.port),
    host ? deps.connectMs(host, 443) : Promise.resolve(null),
  ]);
  const wifi = route && wireless ? parseWireless(wireless, route.iface) : null;
  const tailscaleAddress = deps.interfaces().tailscale0 ? ipv4Of(deps, "tailscale0") : undefined;
  return {
    readAt: deps.now().toISOString(),
    internet: { reachable: internetMs !== null, ms: internetMs },
    convex: host ? { reachable: convexMs !== null, ms: convexMs, host } : null,
    wifi: route && wifi ? { interface: route.iface, ...wifi } : null,
    lan: route
      ? { interface: route.iface, address: ipv4Of(deps, route.iface), gateway: route.gateway }
      : null,
    tailscale:
      tailscaleAddress === undefined
        ? null
        : { up: tailscaleAddress !== null, address: tailscaleAddress },
  };
}
