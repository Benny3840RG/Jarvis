import { readdir, readFile, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { HudHostTelemetry } from "../mcp/jarvisApiClient.js";

export type { HudHostTelemetry };

export type HostTelemetryDeps = {
  readText: (file: string) => Promise<string>;
  listDir: (dir: string) => Promise<string[]>;
  statDisk: (dir: string) => Promise<{ bsize: number; blocks: number; bavail: number }>;
  loadavg: () => number[];
  cores: () => number;
  totalmem: () => number;
  freemem: () => number;
  uptime: () => number;
  now: () => Date;
  diskPath: string;
  sysRoot: string;
};

export const nodeHostTelemetryDeps = (diskPath = process.cwd()): HostTelemetryDeps => ({
  readText: (file) => readFile(file, "utf8"),
  listDir: (dir) => readdir(dir),
  statDisk: async (dir) => {
    const s = await statfs(dir);
    return { bsize: Number(s.bsize), blocks: Number(s.blocks), bavail: Number(s.bavail) };
  },
  loadavg: () => os.loadavg(),
  cores: () => os.availableParallelism?.() ?? os.cpus().length,
  totalmem: () => os.totalmem(),
  freemem: () => os.freemem(),
  uptime: () => os.uptime(),
  now: () => new Date(),
  diskPath,
  sysRoot: "/",
});

const clampPercent = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

async function readNumber(deps: HostTelemetryDeps, file: string): Promise<number | null> {
  const raw = await optional(() => deps.readText(file));
  if (raw === null) return null;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : null;
}

async function listEntries(deps: HostTelemetryDeps, dir: string): Promise<string[]> {
  return (await optional(() => deps.listDir(dir))) ?? [];
}

async function availableMemory(deps: HostTelemetryDeps): Promise<number> {
  const meminfo = await optional(() => deps.readText(path.join(deps.sysRoot, "proc/meminfo")));
  const match = meminfo?.match(/^MemAvailable:\s+(\d+)\s+kB/m);
  return match ? Number(match[1]) * 1024 : deps.freemem();
}

/** Plausible CPU/board temperatures only: 1–125 °C. */
async function hottestTemperature(deps: HostTelemetryDeps): Promise<number | null> {
  const readings: number[] = [];
  const thermal = path.join(deps.sysRoot, "sys/class/thermal");
  for (const zone of await listEntries(deps, thermal)) {
    if (!zone.startsWith("thermal_zone")) continue;
    const milli = await readNumber(deps, path.join(thermal, zone, "temp"));
    if (milli !== null) readings.push(milli / 1000);
  }
  const hwmon = path.join(deps.sysRoot, "sys/class/hwmon");
  if (!readings.length) {
    for (const dev of await listEntries(deps, hwmon)) {
      const milli = await readNumber(deps, path.join(hwmon, dev, "temp1_input"));
      if (milli !== null) readings.push(milli / 1000);
    }
  }
  const valid = readings.filter((c) => c > 0 && c <= 125);
  return valid.length ? Math.round(Math.max(...valid)) : null;
}

async function fastestFan(deps: HostTelemetryDeps): Promise<number | null> {
  const hwmon = path.join(deps.sysRoot, "sys/class/hwmon");
  const speeds: number[] = [];
  for (const dev of await listEntries(deps, hwmon)) {
    for (const entry of await listEntries(deps, path.join(hwmon, dev))) {
      if (!/^fan\d+_input$/.test(entry)) continue;
      const rpm = await readNumber(deps, path.join(hwmon, dev, entry));
      if (rpm !== null && rpm >= 0) speeds.push(rpm);
    }
  }
  return speeds.length ? Math.max(...speeds) : null;
}

async function powerSupply(deps: HostTelemetryDeps): Promise<HudHostTelemetry["power"]> {
  const root = path.join(deps.sysRoot, "sys/class/power_supply");
  let mainsOnline: boolean | null = null;
  let batteryPercent: number | null = null;
  let batteryStatus: string | null = null;
  for (const supply of await listEntries(deps, root)) {
    const type = (await optional(() => deps.readText(path.join(root, supply, "type"))))?.trim();
    if (type === "Mains") {
      const online = await readNumber(deps, path.join(root, supply, "online"));
      if (online !== null) mainsOnline = (mainsOnline ?? false) || online === 1;
    } else if (type === "Battery" && batteryPercent === null) {
      batteryPercent = await readNumber(deps, path.join(root, supply, "capacity"));
      batteryStatus =
        (await optional(() => deps.readText(path.join(root, supply, "status"))))?.trim() || null;
    }
  }
  let source: "ac" | "battery" | null = null;
  if (mainsOnline === true) source = "ac";
  else if (mainsOnline === false || batteryStatus === "Discharging") source = "battery";
  return {
    source,
    batteryPercent: batteryPercent === null ? null : clampPercent(batteryPercent),
    batteryStatus,
  };
}

export async function readHostTelemetry(deps: HostTelemetryDeps): Promise<HudHostTelemetry> {
  const cores = Math.max(1, deps.cores());
  const load1 = deps.loadavg()[0] ?? 0;
  const totalBytes = deps.totalmem();
  const [available, temperatureC, fanRpm, disk, power] = await Promise.all([
    availableMemory(deps),
    hottestTemperature(deps),
    fastestFan(deps),
    optional(() => deps.statDisk(deps.diskPath)),
    powerSupply(deps),
  ]);
  const usedBytes = Math.max(0, totalBytes - available);
  const diskTotal = disk ? disk.blocks * disk.bsize : 0;
  const diskFree = disk ? disk.bavail * disk.bsize : 0;
  return {
    readAt: deps.now().toISOString(),
    cpu: {
      percent: clampPercent((load1 / cores) * 100),
      load1: Math.round(load1 * 100) / 100,
      cores,
    },
    memory: {
      percent: totalBytes > 0 ? clampPercent((usedBytes / totalBytes) * 100) : 0,
      usedBytes,
      totalBytes,
    },
    temperatureC,
    fanRpm,
    disk:
      disk && diskTotal > 0
        ? {
            percent: clampPercent(((diskTotal - diskFree) / diskTotal) * 100),
            freeBytes: diskFree,
            totalBytes: diskTotal,
          }
        : null,
    power,
    uptimeSeconds: Math.round(deps.uptime()),
  };
}
