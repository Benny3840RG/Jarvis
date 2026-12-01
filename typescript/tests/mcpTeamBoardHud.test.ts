import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();

function extract(marker: string): string {
  const match = widget.match(new RegExp(`// BEGIN ${marker}([\\s\\S]*?)// END ${marker}`));
  assert.ok(match, `missing ${marker} block`);
  return match[1] ?? "";
}

describe("Team Board HUD", () => {
  it("keeps the single limits NOW chip and does not invent a crew", () => {
    assert.deepEqual(
      [...widget.matchAll(/data-now-chip="([^"]+)"/g)].map((match) => match[1]),
      ["limits"],
    );
    assert.match(widget, /id="chip-crew"/);
    assert.match(widget, /Crew · UNKNOWN/);
    assert.match(widget, /Names are not invented/);
    assert.doesNotMatch(widget, /Maya|Jordan|Alex|Sam/);
    assert.match(widget, /id="hud-backdrop"/);
    assert.match(widget, /data-hud-panel="now"/);
    assert.match(widget, /Next 3/);
    assert.match(widget, /active\.slice\(1, 4\)/);
    assert.match(widget, /registerHudPanel/);
    assert.match(widget, /NOLAN TOTALITY/);
    assert.match(widget, /CONSOLE 02/);
    assert.match(widget, /OPTIMIZED TOTALITY STATE/);
    assert.match(widget, /PREDICTOR CORE/);
    assert.match(widget, /WAVEFORM ANALYSIS/);
    assert.match(widget, /STABILITY MONITOR/);
    assert.match(widget, /SYSTEM OVERVIEW/);
    assert.match(widget, /CORE ANALYZER/);
    assert.match(widget, /SYSTEM LOAD/);
    assert.match(widget, /SYSTEM EFFICIENCY/);
    assert.match(widget, /TACTICAL OVERLAY/);
    assert.match(widget, /AUX TELEMETRY/);
    assert.match(widget, /class="tac-chart"/);
    assert.match(widget, /class="chart-grid"/);
    assert.match(widget, /No waveform signal/);
    assert.match(widget, /<svg class="core-rings"/);
    assert.match(widget, /class="spin-slow"/);
    assert.match(widget, /class="tick-row"/);
    assert.match(widget, /class="mascot-frame"/);
    assert.match(widget, /font-family:\s*"Rajdhani"/);
    assert.match(widget, /data:font\/woff2;base64,/);
    assert.doesNotMatch(widget, /fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/);
    assert.match(widget, /class="analogue"/);
    assert.match(widget, /class="knob"/);
    assert.match(widget, /class="hud-photo"/);
    assert.match(widget, /data:image\/jpeg;base64,/);
    assert.doesNotMatch(widget, /\b447\b|\b99\.7%|\b0\.999\b|SEAFORD POLICE|SYI 7/);
  });

  it("does not add widget write paths for delete or approval", () => {
    assert.doesNotMatch(widget, /innerHTML/);
    // Owner request (1 Dec 2026): Delete and Dismiss exist, but only behind the
    // two-tap confirm button, never as a one-tap write.
    const deletes = [...widget.matchAll(/callTool\("(delete_task|delete_reminder)"/g)];
    assert.equal(deletes.length, 2);
    assert.match(widget, /function deleteTaskButton\([^)]*\) \{ return confirmButton\(/);
    assert.match(widget, /function dismissReminderButton\([^)]*\) \{ return confirmButton\(/);
    assert.doesNotMatch(widget, /approve_tool_action|reject_tool_action|\/approve|\/execute/);
    assert.doesNotMatch(widget, /JARVIS_APPROVAL_TOKEN\s*=/);
    assert.match(widget, /does not approve, reject, or execute/);
  });

  it("ranks backdrop severity without painting unread limits as a runtime outage", () => {
    const source = extract("hud-team-board");
    const derive = new Function(`${source}; return deriveBackdropSeverity;`)() as (
      snapshot: unknown,
    ) => string;
    assert.equal(derive(null), "UNKNOWN");
    assert.equal(derive({ status: null, limitsState: "UNKNOWN" }), "UNKNOWN");
    assert.equal(
      derive({
        status: { status: "ok", zState: "active" },
        limitsState: "UNKNOWN",
        inbox: { items: [] },
      }),
      "OK",
    );
    assert.equal(
      derive({
        status: { status: "ok", zState: "active" },
        limitsState: "WARN",
        inbox: { items: [] },
      }),
      "WARN",
    );
    assert.equal(
      derive({
        status: { status: "ok", zState: "active" },
        limitsState: "STOPPED",
        inbox: { items: [{ severity: "informational" }] },
      }),
      "STOPPED",
    );
    assert.equal(
      derive({
        status: { status: "unavailable", zState: "active" },
        limitsState: "OK",
      }),
      "STOPPED",
    );
    assert.equal(
      derive({
        status: { status: "ok", zState: "suspended" },
        limitsState: "OK",
      }),
      "STOPPED",
    );
    assert.equal(
      derive({
        status: { status: "degraded", zState: "active" },
        limitsState: "UNKNOWN",
        inbox: null,
      }),
      "WARN",
    );
    assert.equal(
      derive({
        status: { status: "ok", zState: "active" },
        inbox: { items: [{ severity: "critical" }] },
      }),
      "STOPPED",
    );
    assert.equal(
      derive({
        status: { status: "ok", zState: "active" },
        liveWork: { status: "ready", pipeline: { state: "REPAIR_REQUIRED" } },
      }),
      "WARN",
    );
  });

  it("shows a security halt as stopped and blocked, with words for each stage (#839)", () => {
    const source = extract("hud-team-board");
    const backdrop = new Function(`${source}; return deriveBackdropSeverity;`)() as (
      snapshot: unknown,
    ) => string;
    const presence = new Function(`${source}; return deriveHudPresence;`)() as (
      input: unknown,
    ) => string;
    const halted = (state: string, unsettled: number | null = null) => ({
      status: "degraded",
      zState: "active",
      reconciliation: { state: "disabled" },
      layers: { runtime: { status: "ready" } },
      securityHalt: { state, dispatch: "refused", unsettledExecutions: unsettled },
    });
    assert.equal(backdrop({ status: halted("verified-stopped") }), "STOPPED");
    assert.equal(presence({ status: halted("requested"), proposedApprovalCount: 2 }), "blocked");
    assert.equal(
      backdrop({
        status: { status: "ok", zState: "active", securityHalt: { dispatch: "allowed" } },
      }),
      "OK",
    );

    const words = widget.match(/function securityHaltWords\(status\) \{[\s\S]*?\n {8}\}/);
    assert.ok(words, "missing securityHaltWords");
    const describe = new Function(`${words[0]}; return securityHaltWords;`)() as (
      status: unknown,
    ) => string | null;
    assert.equal(describe({ status: "ok" }), null, "a service without the field shows no halt");
    assert.equal(describe({ securityHalt: { dispatch: "allowed", state: "running" } }), null);
    assert.equal(describe(halted("verified-stopped")), "verified stopped");
    assert.equal(describe(halted("acknowledged", 2)), "stopping · 2 still running");
    assert.equal(describe(halted("requested")), "not acknowledged by the service");
    assert.equal(describe(halted("unverifiable")), "cannot be verified");
  });

  it("derives presence from status and does not invent listening or processing", () => {
    const source = extract("hud-team-board");
    const derive = new Function(`${source}; return deriveHudPresence;`)() as (
      input: unknown,
    ) => string;
    assert.equal(derive({}), "connecting");
    assert.equal(
      derive({ status: { status: "unavailable", zState: "active", layers: {} } }),
      "offline",
    );
    assert.equal(
      derive({
        status: {
          status: "ok",
          zState: "active",
          reconciliation: { state: "disabled" },
          layers: { runtime: { status: "ready" } },
        },
      }),
      "idle",
    );
    assert.equal(
      derive({
        status: {
          status: "ok",
          zState: "active",
          reconciliation: { state: "disabled" },
          layers: { runtime: { status: "ready" } },
        },
        proposedApprovalCount: 1,
      }),
      "waiting_for_approval",
    );
    for (const presence of ["listening", "processing", "executing"]) {
      assert.equal(derive({ status: null }) === presence, false);
    }
    assert.doesNotMatch(source, /listening|processing|executing/);
  });

  it("pauses the instrument when the tab is hidden or motion is reduced", () => {
    const source = extract("hud-backdrop");
    assert.match(source, /document\.hidden/);
    assert.match(source, /prefers-reduced-motion:\s*reduce/);
    assert.match(source, /cancelAnimationFrame/);
    assert.match(source, /requestAnimationFrame/);
    assert.match(source, /INSTRUMENT STILL/);
    assert.match(source, /INSTRUMENT LIVE/);
    assert.doesNotMatch(source, /\b447\b|\b75%|\b109\b/);
    assert.match(widget, /data-console-motion/);
  });
});
