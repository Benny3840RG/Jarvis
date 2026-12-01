import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const source = widget.match(
  /(function localDay\(ms\)[\s\S]*?function renderStabilityNeedles\([^\n]*)/,
)?.[1];

type Day = { key: string; label: string; count: number };

function load(lastStatusAt = 0) {
  assert.ok(source, "Focus reading helpers not found in the bundled HUD");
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
  const state = { lastStatusAt, reminders: [] as unknown[], remindersLoaded: true, brief: null };
  const api = new Function(
    "state",
    "byId",
    "text",
    "STATUS_STALE_MS",
    `${source}; return { localDay, upcomingByDay, predictorSummary, stabilityLevels, needleTip, renderStabilityNeedles };`,
  )(state, byId, text, 45_000) as {
    localDay(ms: number): string;
    upcomingByDay(
      reminders: unknown[],
      brief: unknown,
      now: number,
    ): { days: Day[]; overdue: number };
    predictorSummary(days: Day[], overdue: number): string;
    stabilityLevels(status: unknown, lastStatusAt: number, now: number): Record<string, number>;
    needleTip(level: number): { x2: string; y2: string };
    renderStabilityNeedles(status: unknown, now: number): void;
  };
  return { api, elements };
}

describe("Focus Predictor Core: what is due over the next 7 days", () => {
  it("counts dated reminders and booked jobs per local day, and overdue separately", () => {
    const { api } = load();
    const now = new Date(2026, 11, 1, 9, 0).getTime();
    const at = (dayOffset: number, hour: number) =>
      new Date(2026, 11, 1 + dayOffset, hour, 0).getTime();
    const { days, overdue } = api.upcomingByDay(
      [
        { dueAt: at(0, 15) },
        { dueAt: at(3, 9) },
        { dueAt: at(3, 17) },
        { dueAt: at(-1, 9) },
        { dueAt: at(9, 9) },
        { dueRaw: "someday" },
      ],
      {
        scheduled: {
          overdueCount: 2,
          today: [{ scheduledFor: "2026-12-01" }],
          thisWeek: [{ scheduledFor: "2026-12-04" }, { scheduledFor: "2026-12-06" }],
        },
      },
      now,
    );
    assert.equal(days.length, 7);
    assert.equal(days[0]!.label, "Today");
    assert.deepEqual(
      days.map((day) => day.count),
      [2, 0, 0, 3, 0, 1, 0],
    );
    assert.equal(overdue, 3);
    assert.equal(
      api.predictorSummary(days, overdue),
      `Next 7 days: 6 due · busiest ${days[3]!.label} (3) · 3 overdue`,
    );
    assert.equal(
      api.predictorSummary(
        days.map((day) => ({ ...day, count: 0 })),
        0,
      ),
      "Nothing due in the next 7 days",
    );
  });
});

describe("Focus Stability Monitor: needles from live health", () => {
  const healthy = {
    status: "ok",
    provider: { reachability: "ok", authentication: "ok", schemaCompatibility: "compatible" },
    voiceConversation: { status: "configured" },
  };

  it("reads host, brain, store and link levels", () => {
    const { api } = load();
    assert.deepEqual(api.stabilityLevels(healthy, 1_000, 1_000), {
      host: 1,
      mem: 1,
      store: 1,
      link: 1,
    });
    assert.deepEqual(
      api.stabilityLevels(
        {
          status: "degraded",
          provider: { reachability: "ok", authentication: "failed" },
          voiceConversation: { status: "not-configured" },
        },
        1_000,
        23_500,
      ),
      { host: 0.5, mem: 0, store: 0.5, link: 0.5 },
    );
    assert.deepEqual(api.stabilityLevels(null, 0, 1), { host: 0, mem: 0, store: 0, link: 0 });
  });

  it("parks at the old resting point for zero and sweeps to the right for full", () => {
    const { api } = load();
    assert.deepEqual(api.needleTip(0), { x2: "24.4", y2: "55.6" });
    assert.deepEqual(api.needleTip(0.5), { x2: "40.0", y2: "18.0" });
    assert.deepEqual(api.needleTip(1), { x2: "55.6", y2: "55.6" });
    assert.deepEqual(api.needleTip(7), api.needleTip(1));
  });

  it("moves each needle and says which dials are low", () => {
    const { api, elements } = load(1_000);
    api.renderStabilityNeedles(
      { ...healthy, voiceConversation: { status: "not-configured" } },
      1_000,
    );
    assert.equal(elements.get("needle-host")!.attrs.get("x2"), "55.6");
    assert.equal(elements.get("needle-mem")!.attrs.get("x2"), "24.4");
    assert.equal(elements.get("stability-state")!.textContent, "3 of 4 steady · low: BRAIN");
    api.renderStabilityNeedles(null, 1_000);
    assert.equal(elements.get("stability-state")!.textContent, "UNKNOWN · no status yet");
  });

  it("gives every needle its own id in the template", () => {
    for (const name of ["host", "mem", "store", "link"]) {
      assert.match(widget, new RegExp(`id="needle-${name}" class="dial-needle"`));
    }
  });
});
