import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const source = widget.match(
  /(const LATENCY_WINDOW_MS = [\s\S]*?function renderWaveform\([^\n]*)/,
)?.[1];

type Sample = { at: number; ms: number | null; ok: boolean };

function load() {
  assert.ok(source, "waveform helpers not found in the bundled HUD");
  const state: { latency?: Sample[] } = {};
  const elements = new Map<string, { textContent: string; attributes: Map<string, string> }>();
  const byId = (id: string) => {
    if (!elements.has(id)) {
      const attributes = new Map<string, string>();
      elements.set(id, { textContent: "", attributes });
    }
    const element = elements.get(id)!;
    return {
      get textContent() {
        return element.textContent;
      },
      set textContent(value: string) {
        element.textContent = value;
      },
      setAttribute: (name: string, value: string) => element.attributes.set(name, value),
    };
  };
  const text = (el: { textContent: string }, value: unknown) => {
    el.textContent = String(value);
  };
  const api = new Function(
    "state",
    "byId",
    "text",
    `${source}; return { recordLatency, waveformScale, waveformPoints, waveformSummary, renderWaveform };`,
  )(state, byId, text) as {
    recordLatency(ms: number, ok: boolean, now?: number): void;
    waveformScale(samples: Sample[]): number;
    waveformPoints(samples: Sample[], now: number, scale: number): string;
    waveformSummary(samples: Sample[]): string;
    renderWaveform(now?: number): void;
  };
  return { api, state, elements };
}

describe("Focus waveform: NOLAN response time", () => {
  it("keeps only the last 10 minutes of samples", () => {
    const { api, state } = load();
    api.recordLatency(40.4, true, 0);
    api.recordLatency(0, false, 300_000);
    api.recordLatency(12, true, 700_000);
    assert.deepEqual(state.latency, [
      { at: 300_000, ms: null, ok: false },
      { at: 700_000, ms: 12, ok: true },
    ]);
  });

  it("scales to the worst answered check and plots misses at the top", () => {
    const { api } = load();
    assert.equal(api.waveformScale([]), 100);
    assert.equal(api.waveformScale([{ at: 0, ms: 230, ok: true }]), 300);
    const now = 600_000;
    assert.equal(
      api.waveformPoints(
        [
          { at: 0, ms: 50, ok: true },
          { at: 300_000, ms: null, ok: false },
          { at: 600_000, ms: 100, ok: true },
        ],
        now,
        100,
      ),
      "8.0,36.0 150.0,8.0 292.0,8.0",
    );
  });

  it("stretches the time axis to what has been sampled, between 2 and 10 minutes", () => {
    const { api } = load();
    const fresh = api
      .waveformPoints(
        [
          { at: 0, ms: 0, ok: true },
          { at: 60_000, ms: 0, ok: true },
        ],
        60_000,
        100,
      )
      .split(" ");
    assert.deepEqual(fresh, ["150.0,64.0", "292.0,64.0"]);
  });

  it("summarises the reading in plain words, and says so when there is none", () => {
    const { api } = load();
    assert.equal(api.waveformSummary([]), "No waveform signal.");
    assert.equal(
      api.waveformSummary([
        { at: 1, ms: 30, ok: true },
        { at: 2, ms: null, ok: false },
        { at: 3, ms: 12, ok: true },
      ]),
      "Response time · now 12 ms · peak 30 ms · 3 checks in 10 min · 1 missed",
    );
    assert.equal(
      api.waveformSummary([{ at: 1, ms: null, ok: false }]),
      "Response time · now no answer · 1 check in 10 min · 1 missed",
    );
  });

  it("draws the trace, dims the flat line and relabels the axis", () => {
    const { api, elements } = load();
    api.renderWaveform(0);
    assert.equal(elements.get("waveform-state")!.textContent, "No waveform signal.");
    assert.equal(elements.get("waveform-line")!.attributes.get("points"), "");
    assert.equal(elements.get("waveform-flat")!.attributes.get("opacity"), "1");
    api.recordLatency(20, true, 1_000);
    api.recordLatency(140, true, 16_000);
    api.renderWaveform(16_000);
    assert.notEqual(elements.get("waveform-line")!.attributes.get("points"), "");
    assert.equal(elements.get("waveform-flat")!.attributes.get("opacity"), "0.2");
    assert.equal(elements.get("waveform-axis-top")!.textContent, "200");
    assert.equal(elements.get("waveform-axis-mid")!.textContent, "100");
    assert.match(elements.get("waveform-state")!.textContent, /^Response time · now 140 ms/);
  });

  it("samples /healthz every 15 seconds on /hud only and no longer calls itself ornament", () => {
    assert.match(widget, /window\.setInterval\(sampleLatency,15000\); void sampleLatency\(\);/);
    assert.match(widget, /location\.pathname !== "\/hud"/);
    assert.match(widget, /fetch\("\/healthz", \{ cache: "no-store"/);
    const plate = widget.slice(widget.indexOf("WAVEFORM ANALYSIS"));
    assert.doesNotMatch(plate.slice(0, plate.indexOf("</section>")), /ORNAMENT|ornament/);
  });
});
