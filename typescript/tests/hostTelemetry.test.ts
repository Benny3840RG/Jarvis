import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

import { readHostTelemetry, type HostTelemetryDeps } from "../src/http/hostTelemetry.js";

function deps(
  files: Record<string, string>,
  overrides: Partial<HostTelemetryDeps> = {},
): HostTelemetryDeps {
  const root = "/fake";
  const abs = (p: string) => path.join(root, p);
  const table = new Map(Object.entries(files).map(([k, v]) => [abs(k), v]));
  return {
    readText: async (file) => {
      const value = table.get(file);
      if (value === undefined) throw new Error("ENOENT " + file);
      return value;
    },
    listDir: async (dir) => {
      const prefix = dir.endsWith("/") ? dir : dir + "/";
      const names = new Set<string>();
      for (const key of table.keys())
        if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split("/")[0]!);
      if (!names.size) throw new Error("ENOENT " + dir);
      return [...names];
    },
    statDisk: async () => ({ bsize: 4096, blocks: 1000, bavail: 250 }),
    loadavg: () => [2, 1, 0.5],
    cores: () => 8,
    totalmem: () => 16 * 1024 ** 3,
    freemem: () => 1 * 1024 ** 3,
    uptime: () => 3600.4,
    now: () => new Date("2026-12-02T01:00:00Z"),
    diskPath: "/data",
    sysRoot: root,
    ...overrides,
  };
}

const LAPTOP = {
  "proc/meminfo": "MemTotal: 16777216 kB\nMemFree: 1048576 kB\nMemAvailable: 8388608 kB\n",
  "sys/class/thermal/thermal_zone0/type": "acpitz\n",
  "sys/class/thermal/thermal_zone0/temp": "47000\n",
  "sys/class/thermal/thermal_zone1/temp": "61500\n",
  "sys/class/hwmon/hwmon3/name": "thinkpad\n",
  "sys/class/hwmon/hwmon3/fan1_input": "2400\n",
  "sys/class/power_supply/ACAD/type": "Mains\n",
  "sys/class/power_supply/ACAD/online": "1\n",
  "sys/class/power_supply/BAT1/type": "Battery\n",
  "sys/class/power_supply/BAT1/capacity": "87\n",
  "sys/class/power_supply/BAT1/status": "Charging\n",
};

describe("host telemetry for the HUD Focus gauges", () => {
  it("reads CPU, memory (MemAvailable), hottest zone, fan, disk, power and uptime", async () => {
    const t = await readHostTelemetry(deps(LAPTOP));
    assert.deepEqual(t.cpu, { percent: 25, load1: 2, cores: 8 });
    assert.equal(t.memory.percent, 50);
    assert.equal(t.temperatureC, 62);
    assert.equal(t.fanRpm, 2400);
    assert.deepEqual(t.disk, { percent: 75, freeBytes: 250 * 4096, totalBytes: 1000 * 4096 });
    assert.deepEqual(t.power, { source: "ac", batteryPercent: 87, batteryStatus: "Charging" });
    assert.equal(t.uptimeSeconds, 3600);
    assert.equal(t.readAt, "2026-12-02T01:00:00.000Z");
  });

  it("reports missing sensors as null rather than guessing", async () => {
    const t = await readHostTelemetry(
      deps({}, { statDisk: async () => Promise.reject(new Error("EACCES")) }),
    );
    assert.equal(t.temperatureC, null);
    assert.equal(t.fanRpm, null);
    assert.equal(t.disk, null);
    assert.deepEqual(t.power, { source: null, batteryPercent: null, batteryStatus: null });
    assert.equal(t.memory.percent, 94, "falls back to os.freemem without /proc/meminfo");
  });

  it("clamps CPU over 100% and ignores implausible temperatures", async () => {
    const t = await readHostTelemetry(
      deps(
        {
          "sys/class/thermal/thermal_zone0/temp": "-273000",
          "sys/class/hwmon/hwmon0/temp1_input": "55000",
        },
        { loadavg: () => [20] },
      ),
    );
    assert.equal(t.cpu.percent, 100);
    assert.equal(
      t.temperatureC,
      null,
      "a bogus zone is dropped; hwmon is only a fallback when zones read nothing",
    );
  });

  it("says battery when mains is offline", async () => {
    const t = await readHostTelemetry(
      deps({
        ...LAPTOP,
        "sys/class/power_supply/ACAD/online": "0\n",
        "sys/class/power_supply/BAT1/status": "Discharging\n",
      }),
    );
    assert.equal(t.power.source, "battery");
  });
});
