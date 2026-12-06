import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const source = widget.match(
  /(function renderReadingRows\([\s\S]*?function renderDataSources\(now\)[^\n]*)/,
)?.[1];

const NOW = Date.parse("2026-12-02T02:00:00Z");
const STALE_MS = 45_000;
const KEYS = ["store", "tasks", "reminders", "quotes", "inbox", "activity", "approvals", "feeds"];
type Rows = Record<string, { text: string; state: string }>;
type Api = {
  dataSourceReadings(state: unknown, now: number, staleMs: number): Rows;
  dataSourcesSummary(state: unknown, rows: Rows, now: number): string;
  renderDataSources(now: number): void;
};

function healthy(): Record<string, unknown> {
  return {
    status: {
      provider: {
        name: "convex",
        reachability: "ok",
        authentication: "ok",
        schemaCompatibility: "compatible",
      },
      integrations: [{ name: "quote-delivery", stage: "implemented", status: "not-commissioned" }],
    },
    lastStatusAt: NOW - 4_000,
    tasksLoaded: true,
    tasks: [{ completed: false }, { completed: true }],
    remindersLoaded: true,
    reminders: [{}],
    quoteRegisterStatus: "ready",
    quotes: [{}, {}, {}],
    inbox: { items: [{}], sources: [{ source: "reminders", status: "available" }] },
    activity: { status: "available", events: [{ occurredAt: "2026-12-02T01:30:00Z" }] },
    approvals: { status: "ready", proposedCount: 1, capped: false },
    development: { readAt: "2026-12-02T01:58:00Z", main: { sha: "abc" } },
    network: { readAt: "2026-12-02T01:59:50Z" },
    host: { readAt: "2026-12-02T01:59:55Z" },
  };
}

function load(state: Record<string, unknown>) {
  assert.ok(source, "DATA LIST helpers not found in the bundled HUD");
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
    "STATUS_STALE_MS",
    `${source}; return { dataSourceReadings, dataSourcesSummary, renderDataSources };`,
  )(state, byId, text, STALE_MS) as Api;
  return { api, elements };
}

describe("HUD DATA LIST shows every source the HUD reads", () => {
  it("reads each source as healthy, with counts and cache ages", () => {
    const state = healthy();
    const { api } = load(state);
    const rows = api.dataSourceReadings(state, NOW, STALE_MS);
    assert.deepEqual(Object.keys(rows), KEYS);
    assert.deepEqual(rows.store, { text: "convex · healthy", state: "ok" });
    assert.deepEqual(rows.tasks, { text: "1 open task", state: "ok" });
    assert.deepEqual(rows.reminders, { text: "1 reminder", state: "ok" });
    assert.deepEqual(rows.quotes, { text: "3 quotes in register", state: "ok" });
    assert.deepEqual(rows.inbox, { text: "1 item", state: "ok" });
    assert.deepEqual(rows.activity, { text: "last 30 min ago", state: "ok" });
    assert.deepEqual(rows.approvals, { text: "1 waiting", state: "ok" });
    assert.deepEqual(rows.feeds, { text: "3 of 3 fresh", state: "ok", look: [] });
    assert.equal(api.dataSourcesSummary(state, rows, NOW), "All 8 live sources healthy · 4 s ago");
  });

  it("is UNKNOWN before the first snapshot, never healthy", () => {
    const state = {};
    const { api } = load(state);
    const rows = api.dataSourceReadings(state, NOW, STALE_MS);
    assert.ok(KEYS.every((key) => rows[key]!.state === "unknown"));
    assert.equal(api.dataSourcesSummary(state, rows, NOW), "UNKNOWN · no snapshot yet");
  });

  it("marks failures red and degraded or stale reads amber, and names them", () => {
    const state = healthy();
    state.status = {
      provider: {
        name: "convex",
        reachability: "failed",
        authentication: "unknown",
        schemaCompatibility: "unknown",
      },
    };
    state.inbox = null;
    state.development = {
      readAt: "2026-12-02T01:58:00Z",
      error: "GitHub answered 403",
      main: null,
    };
    state.network = { readAt: "2026-12-02T01:50:00Z" };
    const { api } = load(state);
    const rows = api.dataSourceReadings(state, NOW, STALE_MS);
    assert.deepEqual(rows.store, { text: "unreachable", state: "bad" });
    assert.deepEqual(rows.inbox, { text: "read failed", state: "bad" });
    assert.deepEqual(rows.feeds, {
      text: "github unreachable +1",
      state: "bad",
      look: ["GITHUB", "NETWORK"],
    });
    assert.equal(
      api.dataSourcesSummary(state, rows, NOW),
      "Check STORE, INBOX, GITHUB, NETWORK · 4 s ago",
    );
  });

  it("turns snapshot rows amber when the snapshot itself is stale", () => {
    const state = healthy();
    state.lastStatusAt = NOW - 120_000;
    const { api } = load(state);
    const rows = api.dataSourceReadings(state, NOW, STALE_MS);
    assert.deepEqual(rows.tasks, { text: "stale · 1 open task", state: "warn" });
    assert.equal(rows.store!.state, "warn");
  });

  it("says a reading this view does not carry is not read here", () => {
    const state = healthy();
    delete state.host;
    delete state.network;
    delete state.development;
    const { api } = load(state);
    const rows = api.dataSourceReadings(state, NOW, STALE_MS);
    assert.deepEqual(rows.feeds, { text: "not read here", state: "unknown", look: [] });
    assert.equal(api.dataSourcesSummary(state, rows, NOW), "All 7 live sources healthy · 4 s ago");
  });

  it("treats a store that needs no authentication as healthy", () => {
    const state = healthy();
    (state.status as { provider: Record<string, string> }).provider.authentication = "not-required";
    const { api } = load(state);
    assert.deepEqual(api.dataSourceReadings(state, NOW, STALE_MS).store, {
      text: "convex · healthy",
      state: "ok",
    });
  });

  it("names a single stale live feed", () => {
    const state = healthy();
    state.host = { readAt: "2026-12-02T01:55:00Z" };
    const { api } = load(state);
    const rows = api.dataSourceReadings(state, NOW, STALE_MS);
    assert.deepEqual(rows.feeds, { text: "host stale · 5 min ago", state: "warn", look: ["HOST"] });
    assert.equal(api.dataSourcesSummary(state, rows, NOW), "Check HOST · 4 s ago");
  });

  it("shows a spent GitHub rate limit as amber, not a failure", () => {
    const state = healthy();
    state.development = {
      readAt: "2026-12-02T01:58:00Z",
      main: null,
      error: "GitHub rate limit reached",
      rateLimitedUntil: "2026-12-02T02:30:00Z",
    };
    const { api } = load(state);
    const rows = api.dataSourceReadings(state, NOW, STALE_MS);
    assert.deepEqual(rows.feeds, { text: "github rate limited", state: "warn", look: ["GITHUB"] });
  });

  it("renders every row and the summary tag", () => {
    const state = healthy();
    const { api, elements } = load(state);
    api.renderDataSources(NOW);
    assert.equal(elements.get("src-tasks-value")!.textContent, "1 open task");
    assert.equal(elements.get("src-store")!.attrs.get("data-state"), "ok");
    assert.equal(elements.get("src-feeds-value")!.textContent, "3 of 3 fresh");
    assert.equal(
      elements.get("data-sources-state")!.textContent,
      "All 8 live sources healthy · 4 s ago",
    );
  });

  it("has a row in the HUD for each source and no decorative bars", () => {
    for (const key of KEYS) {
      assert.match(widget, new RegExp(`id="src-${key}"[^>]*data-state="unknown"`));
      assert.match(widget, new RegExp(`id="src-${key}-value"`));
    }
    assert.match(widget, /id="data-sources-state"/);
    assert.doesNotMatch(widget, /class="data-chrome"/);
  });
});
