import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const source = widget.match(
  /(function renderReadingRows\([\s\S]*?function renderNetworkPlate\(\)[^\n]*)/,
)?.[1];

const NOW = Date.parse("2026-12-02T02:00:00Z");
const dev = {
  repository: "Benny3840RG/Jarvis",
  readAt: "2026-12-02T02:00:00Z",
  deployed: { sha: "164afab2a957428d867b92b53bc49408fe3524e7", matchesMain: true, behindBy: 0 },
  main: {
    sha: "164afab2a957428d867b92b53bc49408fe3524e7",
    title: "feat(hud): host gauges (#920)",
    committedAt: "2026-12-02T01:39:00Z",
  },
  ci: { state: "passing", failing: [] as string[] },
  openPullRequests: 7,
};
const net = {
  readAt: "2026-12-02T02:00:00Z",
  internet: { reachable: true, ms: 8 },
  convex: { reachable: true, ms: 12, host: "x.convex.cloud" },
  wifi: { interface: "wlp8s0", qualityPercent: 79, signalDbm: -55 },
  lan: { interface: "wlp8s0", address: "192.168.5.11", gateway: "192.168.4.1" },
  tailscale: { up: true, address: "100.108.241.116" },
};

function load(stateInit: Record<string, unknown>) {
  assert.ok(source, "DEV STATUS / NETWORK helpers not found in the bundled HUD");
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
  type Rows = Record<string, { text: string; state: string }>;
  const api = new Function(
    "state",
    "byId",
    "text",
    `${source}; return { devReadings, devSummary, renderDevStatus, netReadings, renderNetworkPlate, liveWorkReading, relativeAge };`,
  )(stateInit, byId, text) as {
    devReadings(dev: unknown, live: unknown, now: number): Rows;
    devSummary(dev: unknown, rows: Rows): string;
    renderDevStatus(now: number): void;
    netReadings(net: unknown): Rows | null;
    renderNetworkPlate(): void;
    liveWorkReading(live: unknown): { text: string; state: string };
    relativeAge(iso: string, now: number): string;
  };
  const read = (id: string) => elements.get(id)?.textContent;
  const attr = (id: string, name: string) => elements.get(id)?.attrs.get(name);
  return { api, read, attr };
}

describe("Focus DEV STATUS plate", () => {
  it("shows the running commit against main, CI, open PRs, Live Work and the last merge", () => {
    const { api, read, attr } = load({
      development: dev,
      liveWork: { status: "available", pipeline: null },
    });
    api.renderDevStatus(NOW);
    assert.equal(read("dev-deployed-value"), "164afab · = main");
    assert.equal(read("dev-ci-value"), "green");
    assert.equal(read("dev-prs-value"), "7 open");
    assert.equal(read("dev-livework-value"), "nothing running");
    assert.equal(read("dev-merge-value"), "21 min ago · feat(hud): host gauges (#920)");
    assert.equal(attr("dev-deployed", "data-state"), "ok");
    assert.equal(read("dev-status"), "Up to date · CI green");
  });

  it("flags a pending deploy, failing CI and a mission needing repair", () => {
    const { api } = load({});
    const behind = {
      ...dev,
      deployed: { sha: "d6ba3b3a", matchesMain: false, behindBy: 2 },
      ci: { state: "failing", failing: ["audit", "lint", "test"] },
    };
    const live = {
      status: "available",
      pipeline: {
        state: "REPAIR_REQUIRED",
        subjectId: "github-development:Benny3840RG/Jarvis:838",
      },
    };
    const rows = api.devReadings(behind, live, NOW);
    assert.deepEqual(rows.deployed, { text: "d6ba3b3 · 2 behind main", state: "warn" });
    assert.deepEqual(rows.ci, { text: "failing · audit, lint +1", state: "bad" });
    assert.deepEqual(rows.livework, { text: "#838 · repair required", state: "bad" });
    assert.equal(
      api.devSummary(behind, rows),
      "Deploy pending · 2 behind · CI failing · Live Work needs repair",
    );
  });

  it("says UNKNOWN when GitHub was not read, never inventing a state", () => {
    const { api, read, attr } = load({ development: null, liveWork: null });
    api.renderDevStatus(NOW);
    assert.equal(read("dev-status"), "UNKNOWN · no GitHub reading");
    assert.equal(attr("dev-ci", "data-state"), "unknown");
    const unreachable = {
      ...dev,
      main: null,
      ci: null,
      openPullRequests: null,
      error: "GitHub answered 403",
    };
    assert.equal(
      api.devSummary(unreachable, api.devReadings(unreachable, null, NOW)),
      "UNKNOWN · GitHub unreachable",
    );
  });

  it("says when GitHub's rate limit is spent and when it comes back", () => {
    const { api } = load({});
    const limited = {
      ...dev,
      main: null,
      ci: null,
      openPullRequests: null,
      error: "GitHub rate limit reached",
      rateLimitedUntil: "2026-12-02T02:30:00Z",
    };
    assert.match(
      api.devSummary(limited, api.devReadings(limited, null, NOW)),
      /^UNKNOWN · GitHub rate limit, back \S/,
    );
  });

  it("reads relative ages plainly", () => {
    const { api } = load({});
    assert.equal(api.relativeAge("2026-12-02T01:59:50Z", NOW), "just now");
    assert.equal(api.relativeAge("2026-12-01T20:00:00Z", NOW), "6 h ago");
    assert.equal(api.relativeAge("2026-11-28T02:00:00Z", NOW), "4 d ago");
  });
});

describe("Focus NETWORK INTEGRITY plate", () => {
  it("shows internet, Convex, Wi-Fi, LAN and Tailscale", () => {
    const { api, read, attr } = load({ network: net });
    api.renderNetworkPlate();
    assert.equal(read("net-internet-value"), "reachable · 8 ms");
    assert.equal(read("net-convex-value"), "reachable · 12 ms");
    assert.equal(read("net-wifi-value"), "79% · -55 dBm");
    assert.equal(read("net-lan-value"), "192.168.5.11 via 192.168.4.1");
    assert.equal(read("net-tailscale-value"), "up · 100.108.241.116");
    assert.equal(attr("net-wifi", "data-state"), "ok");
    assert.equal(read("network-version"), "All links healthy");
  });

  it("names the links that need a look", () => {
    const { api, read } = load({
      network: {
        ...net,
        internet: { reachable: false, ms: null },
        wifi: { ...net.wifi, qualityPercent: 40 },
        tailscale: { up: false, address: null },
      },
    });
    api.renderNetworkPlate();
    assert.equal(read("network-version"), "Check INTERNET, WI-FI, TAILSCALE");
  });

  it("tells wired from missing Wi-Fi stats, and Convex not in use", () => {
    const { api } = load({});
    const wired = api.netReadings({
      ...net,
      wifi: null,
      convex: null,
      lan: { ...net.lan, interface: "enp9s0" },
    })!;
    assert.deepEqual(wired.wifi, { text: "wired", state: "ok" });
    assert.deepEqual(wired.convex, { text: "not used", state: "unknown" });
    const noStats = api.netReadings({ ...net, wifi: null })!;
    assert.deepEqual(noStats.wifi, { text: "no stats", state: "unknown" });
  });

  it("says UNKNOWN without a network reading", () => {
    const { api, read } = load({ network: null });
    api.renderNetworkPlate();
    assert.equal(read("network-version"), "UNKNOWN · no network reading");
  });
});

describe("HUD markup", () => {
  it("has live rows on both plates and drops the fixed texts", () => {
    for (const key of ["deployed", "ci", "prs", "livework", "merge"])
      assert.match(widget, new RegExp(`id="dev-${key}" data-state="unknown"`));
    for (const key of ["internet", "convex", "wifi", "lan", "tailscale"])
      assert.match(widget, new RegExp(`id="net-${key}" data-state="unknown"`));
    assert.doesNotMatch(widget, /DEVELOPMENT · NOT AUTHORISED/);
    assert.doesNotMatch(widget, /Runtime version\. No invented integrity percent/);
  });
});
