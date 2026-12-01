import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const source = widget.match(
  /(function gaugeNeedleTip\(percent\)[\s\S]*?function renderHostGauges\(\)[^\n]*)/,
)?.[1];

const host = {
  readAt: "2026-12-02T01:00:00.000Z",
  cpu: { percent: 9, load1: 0.75, cores: 8 },
  memory: { percent: 52, usedBytes: 8 * 1024 ** 3, totalBytes: 15.5 * 1024 ** 3 },
  temperatureC: 49,
  fanRpm: null,
  disk: { percent: 41, freeBytes: 120 * 1024 ** 3, totalBytes: 220 * 1024 ** 3 },
  power: { source: "ac", batteryPercent: 100, batteryStatus: "Full" },
  uptimeSeconds: 2 * 86400 + 3 * 3600 + 120,
};

function load(stateInit: Record<string, unknown>) {
  assert.ok(source, "host gauge helpers not found in the bundled HUD");
  const elements = new Map<string, { textContent: string; attrs: Map<string, string> }>();
  const byId = (id: string) => {
    if (!elements.has(id)) elements.set(id, { textContent: "", attrs: new Map() });
    const el = elements.get(id)!;
    return {
      get textContent() {
        return el.textContent;
      },
      set textContent(value: string) {
        el.textContent = value;
      },
      setAttribute: (name: string, value: string) => el.attrs.set(name, value),
    };
  };
  const text = (el: { textContent: string }, value: unknown) => {
    el.textContent = String(value);
  };
  const api = new Function(
    "state",
    "byId",
    "text",
    `${source}; return { gaugeNeedleTip, taskClearance, formatUptime, auxReadings, renderHostGauges };`,
  )(stateInit, byId, text) as {
    gaugeNeedleTip(percent: number): { x2: string; y2: string };
    taskClearance(counts: unknown): { percent: number; done: number; total: number } | null;
    formatUptime(seconds: number): string;
    auxReadings(host: unknown): Record<string, { text: string; state: string }> | null;
    renderHostGauges(): void;
  };
  const read = (id: string) => elements.get(id)?.textContent;
  const attr = (id: string, name: string) => elements.get(id)?.attrs.get(name);
  return { api, read, attr };
}

describe("Focus SYSTEM LOAD and SYSTEM EFFICIENCY dials", () => {
  it("sweeps the needle from the 0 mark to the 100 mark and clamps", () => {
    const { api } = load({});
    assert.deepEqual(api.gaugeNeedleTip(0), { x2: "49.4", y2: "105.7" });
    assert.deepEqual(api.gaugeNeedleTip(50), { x2: "80.0", y2: "40.0" });
    assert.deepEqual(api.gaugeNeedleTip(100), { x2: "110.6", y2: "105.7" });
    assert.deepEqual(api.gaugeNeedleTip(250), api.gaugeNeedleTip(100));
  });

  it("reads CPU load and the share of tasks cleared", () => {
    const { api, read, attr } = load({
      host,
      tasksLoaded: true,
      counts: { activeTasks: 3, completedTasks: 1 },
    });
    api.renderHostGauges();
    assert.equal(read("gauge-load"), "9% CPU");
    assert.equal(attr("gauge-load-needle", "x2"), api.gaugeNeedleTip(9).x2);
    assert.equal(read("gauge-efficiency"), "1 of 4 cleared");
    assert.equal(attr("gauge-efficiency-needle", "y2"), api.gaugeNeedleTip(25).y2);
  });

  it("parks both needles and says UNKNOWN without readings, never inventing one", () => {
    const { api, read, attr } = load({ host: null, tasksLoaded: false, counts: {} });
    api.renderHostGauges();
    assert.equal(read("gauge-load"), "UNKNOWN");
    assert.equal(read("gauge-efficiency"), "UNKNOWN");
    assert.equal(attr("gauge-load-needle", "x2"), "57");
    assert.equal(attr("gauge-efficiency-needle", "y2"), "113");
    assert.equal(read("aux-state"), "UNKNOWN · no host reading");
    assert.equal(attr("aux-temp", "data-state"), "unknown");
  });

  it("says No tasks yet for an empty task list", () => {
    const { api, read } = load({
      host,
      tasksLoaded: true,
      counts: { activeTasks: 0, completedTasks: 0 },
    });
    api.renderHostGauges();
    assert.equal(read("gauge-efficiency"), "No tasks yet");
  });
});

describe("Focus AUX TELEMETRY plate", () => {
  it("shows each host reading, and no sensor for what the host lacks", () => {
    const { api, read, attr } = load({ host, tasksLoaded: true, counts: {} });
    api.renderHostGauges();
    assert.equal(read("aux-temp-value"), "49 °C");
    assert.equal(attr("aux-temp", "data-state"), "ok");
    assert.equal(read("aux-fan-value"), "no sensor");
    assert.equal(attr("aux-fan", "data-state"), "unknown");
    assert.equal(read("aux-memory-value"), "52% · 8.0 GB of 15.5 GB");
    assert.equal(read("aux-disk-value"), "41% · 120 GB free");
    assert.equal(read("aux-power-value"), "Mains · battery 100%");
    assert.equal(read("aux-state"), "Up 2 d 3 h");
  });

  it("warns on heat, full memory or disk, and running on battery", () => {
    const { api } = load({});
    const hot = api.auxReadings({
      ...host,
      temperatureC: 92,
      memory: { ...host.memory, percent: 88 },
    })!;
    assert.equal(hot.temp.state, "bad");
    assert.equal(hot.memory.state, "warn");
    const battery = api.auxReadings({
      ...host,
      power: { source: "battery", batteryPercent: 40, batteryStatus: "Discharging" },
    })!;
    assert.deepEqual(battery.power, { text: "On battery 40%", state: "warn" });
    const flat = api.auxReadings({
      ...host,
      power: { source: "battery", batteryPercent: 6, batteryStatus: "Discharging" },
    })!;
    assert.equal(flat.power.state, "bad");
  });

  it("names what needs a look in the tag", () => {
    const { api, read } = load({
      host: { ...host, temperatureC: 85 },
      tasksLoaded: true,
      counts: {},
    });
    api.renderHostGauges();
    assert.equal(read("aux-state"), "Check TEMP · Up 2 d 3 h");
  });

  it("formats uptime plainly", () => {
    const { api } = load({});
    assert.equal(api.formatUptime(300), "5 min");
    assert.equal(api.formatUptime(3 * 3600 + 600), "3 h 10 min");
  });
});

describe("HUD markup", () => {
  it("has no crew chip or crew panel, and the AUX rows carry ids", () => {
    assert.doesNotMatch(widget, /chip-crew|panel-crew|Crew · UNKNOWN/);
    for (const key of ["temp", "fan", "memory", "disk", "power"]) {
      assert.match(widget, new RegExp(`id="aux-${key}" data-state="unknown"`));
    }
    assert.match(widget, /id="gauge-load-needle"/);
    assert.match(widget, /id="gauge-efficiency-needle"/);
  });

  it("reads Live Work with nothing running as NONE in the Core Analyzer", () => {
    assert.match(
      widget,
      /live\.status === "ready" \|\| live\.status === "available"\)\) liveWord = "NONE"/,
    );
  });
});
