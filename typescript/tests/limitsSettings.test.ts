import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import { renderDangerZonePage } from "../src/settings/dangerZone/page.js";
import { buildDangerZoneModel } from "../src/settings/dangerZone/catalog.js";
import { renderCredentialsPage } from "../src/settings/credentialsPage.js";
import { captureCredentials, type CredentialsRuntime } from "../src/settings/credentialsStatus.js";
import { renderLimitsPage } from "../src/settings/limits/page.js";
import { createLimitsReader } from "../src/settings/limits/liveLimits.js";
import {
  httpRateLimitEntry,
  modelBudgetEntries,
  projectNowChip,
  readProviderQuotaLimits,
  usageState,
  voiceBrainEntry,
  type QuotaChipState,
} from "../src/settings/limits/readModel.js";
import type {
  AssistantState,
  PersistenceProvider,
  Reminder,
  ReminderDue,
  ReminderUpdate,
  Task,
} from "../src/persistence/persistence.js";
import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const openApps: NestFastifyApplication[] = [];

function persistence(): PersistenceProvider {
  return {
    async loadState(): Promise<AssistantState> {
      return {};
    },
    async saveState(): Promise<void> {},
    async listTasks(): Promise<Task[]> {
      return [];
    },
    async addTask(title: string, category: string): Promise<Task> {
      return { id: "task-1", title, category, completed: false, createdAt: 1 };
    },
    async updateTask(): Promise<Task | null> {
      return null;
    },
    async completeTask(): Promise<Task | null> {
      return null;
    },
    async removeTask(): Promise<Task | null> {
      return null;
    },
    async listReminders(): Promise<Reminder[]> {
      return [];
    },
    async addReminder(title: string, _due?: ReminderDue): Promise<Reminder> {
      return { id: "reminder-1", title, createdAt: 1 };
    },
    async updateReminder(_id: string, _update: ReminderUpdate): Promise<Reminder | null> {
      return null;
    },
    async removeReminder(): Promise<Reminder | null> {
      return null;
    },
  };
}

function config(): HttpAppConfig {
  return {
    version: "0.1.0",
    sourceVersion: "limits-test",
    deploymentVersion: null,
    timezone: "Australia/Melbourne",
    currentToken: "limits-service-token-value",
  };
}

function credentials(host: string): CredentialsRuntime {
  return captureCredentials({
    serviceToken: "limits-service-token-value",
    httpHost: host,
    httpPort: 3000,
    mcpHost: "127.0.0.1",
    mcpPort: 8787,
    remoteGatewayEnabled: false,
    tlsTerminated: false,
    oidcConfigured: false,
    originsConfigured: false,
    persistenceProvider: "json",
  });
}

function tabLabels(html: string): string[] {
  const nav = html.slice(html.indexOf('<nav aria-label="Settings">'), html.indexOf("</nav>"));
  return [...nav.matchAll(/>(General|Credentials|Persistence|Limits|Danger zone)</g)].map(
    (match) => match[1] ?? "",
  );
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((item) => item.close()));
});

describe("provider quota read model", () => {
  it("lists the unset quota types as NO LIMIT and takes the chip from enforced limits", () => {
    const model = readProviderQuotaLimits();
    assert.equal(model.store, "unread");
    assert.equal(model.enforced, false);
    assert.equal(model.operatorOnly, true);
    assert.match(model.banner, /Enforced now/);
    assert.match(model.banner, /no quota set/);
    assert.match(model.banner, /Partial OK/);
    assert.deepEqual(
      model.resources.map((resource) => resource.id),
      ["api-provider-rate", "concurrency", "storage-backup", "retention", "delivery"],
    );
    for (const resource of model.resources) {
      assert.equal(resource.chip, "NO LIMIT");
      assert.equal(resource.hardStop, "No hard stop");
      assert.equal(resource.used, null);
      assert.equal(resource.limit, null);
      assert.equal(resource.remaining, null);
    }
    assert.deepEqual(model.enforcedLimits, []);
    assert.equal(model.nowChip.state, "UNKNOWN", "nothing enforced is read: UNKNOWN, never OK");
    assert.equal(model.nowChip.href, "/settings/limits");
    assert.equal(model.nowChip.editable, false);

    const live = readProviderQuotaLimits([
      httpRateLimitEntry({ peak: 3, overLimit: 0, max: 120, timeWindowMs: 60_000 }),
      voiceBrainEntry({ used: 100, limit: 120, windowMs: 3_600_000, lastRateLimitedAt: null }, 0),
    ]);
    assert.equal(live.nowChip.state, "WARN");
    assert.equal(live.nowChip.label, "Limits · WARN");
  });

  it("reads OK, WARN and STOPPED from real usage", () => {
    assert.equal(usageState(0, 120), "OK");
    assert.equal(usageState(95, 120), "OK");
    assert.equal(usageState(96, 120), "WARN");
    assert.equal(usageState(120, 120), "STOPPED");
    assert.equal(usageState(1, 0), "UNKNOWN");

    const busy = httpRateLimitEntry({ peak: 130, overLimit: 2, max: 120, timeWindowMs: 60_000 });
    assert.equal(busy.chip, "STOPPED");
    assert.equal(busy.resetPeriod, "Every minute");
    assert.match(busy.detail, /2 callers are over the limit/);
    const quiet = httpRateLimitEntry({ peak: 4, overLimit: 0, max: 120, timeWindowMs: 60_000 });
    assert.equal(quiet.chip, "OK");
    assert.match(quiet.detail, /4 of 120 requests/);

    const now = Date.parse("2026-12-01T06:00:00Z");
    const voice = voiceBrainEntry(
      { used: 3, limit: 120, windowMs: 3_600_000, lastRateLimitedAt: null },
      now,
    );
    assert.equal(voice.chip, "OK");
    assert.equal(voice.resetPeriod, "Rolling hour");
    assert.match(voice.detail, /3 of 120 .* No voice turn has been refused/);
    const refused = voiceBrainEntry(
      { used: 3, limit: 120, windowMs: 3_600_000, lastRateLimitedAt: now - 60_000 },
      now,
    );
    assert.equal(refused.chip, "WARN");
    assert.match(refused.detail, /last refused for rate at 05:59 UTC/);
    const old = voiceBrainEntry(
      { used: 3, limit: 120, windowMs: 3_600_000, lastRateLimitedAt: now - 3_600_000 },
      now,
    );
    assert.equal(old.chip, "OK");

    assert.deepEqual(
      modelBudgetEntries([{ provider: "openai", used: 120, limit: 120, periodMs: 60_000 }]).map(
        (entry) => [entry.id, entry.chip],
      ),
      [["model-calls-openai", "STOPPED"]],
    );
    const unread = modelBudgetEntries(null);
    assert.equal(unread.length, 1);
    assert.equal(unread[0]!.chip, "UNKNOWN");
  });

  it("builds the live model and treats a failed store read as UNKNOWN", async () => {
    const reader = createLimitsReader({
      http: { usage: () => ({ peak: 1, overLimit: 0, max: 120, timeWindowMs: 60_000 }) },
      voice: {
        usage: () => ({ used: 0, limit: 120, windowMs: 3_600_000, lastRateLimitedAt: null }),
      },
      modelBudget: async () => {
        throw new Error("not deployed");
      },
    });
    const model = await reader();
    assert.deepEqual(
      model.enforcedLimits.map((limit) => [limit.id, limit.chip]),
      [
        ["http-request-rate", "OK"],
        ["voice-brain-calls", "OK"],
        ["model-calls", "UNKNOWN"],
      ],
    );
    assert.equal(model.nowChip.state, "UNKNOWN");
    const healthy = await createLimitsReader({
      http: { usage: () => ({ peak: 1, overLimit: 0, max: 120, timeWindowMs: 60_000 }) },
      voice: null,
      modelBudget: async () => [
        { provider: "gemini", used: 0, limit: 120, periodMs: 60_000 },
        { provider: "openai", used: 2, limit: 120, periodMs: 60_000 },
      ],
    })();
    assert.equal(healthy.nowChip.state, "OK");
    assert.equal(healthy.enforcedLimits.length, 3);
  });

  it("projects a single NOW chip from the worst state", () => {
    const states: QuotaChipState[] = ["OK", "NO LIMIT", "WARN", "UNKNOWN", "STOPPED"];
    const chip = projectNowChip(states);
    assert.equal(chip.count, 1);
    assert.equal(chip.state, "STOPPED");
    assert.equal(chip.href, "/settings/limits");
    assert.equal(chip.editable, false);
    assert.equal(projectNowChip([]).state, "UNKNOWN");
    assert.equal(projectNowChip(["NO LIMIT", "OK"]).state, "OK");
  });

  it("ranks STOPPED above UNKNOWN above WARN above OK", () => {
    assert.equal(projectNowChip(["STOPPED", "UNKNOWN"]).state, "STOPPED");
    assert.equal(projectNowChip(["UNKNOWN", "STOPPED"]).state, "STOPPED");
    assert.equal(projectNowChip(["UNKNOWN", "WARN"]).state, "UNKNOWN");
    assert.equal(projectNowChip(["WARN", "UNKNOWN"]).state, "UNKNOWN");
    assert.equal(projectNowChip(["WARN", "OK"]).state, "WARN");
    assert.equal(projectNowChip(["OK", "WARN"]).state, "WARN");
    assert.equal(projectNowChip(["OK", "WARN", "UNKNOWN", "STOPPED"]).state, "STOPPED");
    assert.equal(projectNowChip(["OK"]).state, "OK");
  });
});

describe("limits page", () => {
  it("shows enforced limits with real usage and unset quotas as NO LIMIT", () => {
    const html = renderLimitsPage(
      readProviderQuotaLimits([
        httpRateLimitEntry({ peak: 4, overLimit: 0, max: 120, timeWindowMs: 60_000 }),
      ]),
    );
    assert.deepEqual(tabLabels(html), [
      "General",
      "Credentials",
      "Persistence",
      "Limits",
      "Danger zone",
    ]);
    assert.match(html, /Enforced now/);
    assert.match(html, /No quota set/);
    assert.match(html, /Partial OK/);
    assert.match(html, /Operator only/);
    assert.match(html, /no team-admin path/);
    assert.match(html, /HTTP request rate \(per caller\)/);
    assert.match(html, /<dt>Used<\/dt><dd>4<\/dd>/);
    assert.match(html, /<dt>Limit<\/dt><dd>120<\/dd>/);
    assert.match(html, /Limits · OK/);
    assert.match(html, /data-confirm="CHANGE LIMIT"/);
    assert.match(html, /Nothing was enforced/);
    assert.match(html, /class="cancel" autofocus/);
    assert.match(html, /min-height:44px/);
    assert.match(html, /prefers-reduced-motion:\s*reduce/);
    assert.match(html, /#1c1612/);
    assert.match(html, /#c47b4a/);
    assert.equal(html.split('data-chip="OK"').length - 1, 1);
    assert.equal(html.split('data-chip="NO LIMIT"').length - 1, 5);
    assert.doesNotMatch(html, /data-chip="UNKNOWN"/);
    assert.equal(html.split("No hard stop").length - 1, 5);
    assert.equal(html.split(">Soft<").length - 1, 5);
    assert.equal(html.split(">Hard<").length - 1, 5);
    assert.doesNotMatch(html, /sessionStorage|localStorage|fetch\(|XMLHttpRequest|Bearer/);
    assert.doesNotMatch(html, /#39ff88|#b933ff|#ff2fbf|#39e6ff/i);
    assert.doesNotMatch(html, /<svg|sparkline|mascot/i);
    assert.doesNotMatch(
      html,
      /data-resource="(?:seats|billing|paywall|notifications|sessions|team-admin)"/,
    );
    assert.match(html, /href="\/settings\/limits"/);
    assert.match(html, /connect-src 'none'/);
  });
});

describe("limits shell", () => {
  it("places Limits after Persistence and projects one NOW chip", () => {
    assert.deepEqual(
      [...widget.matchAll(/data-settings-tab="([^"]+)"/g)].map((match) => match[1]),
      ["general", "credentials", "persistence", "limits", "danger"],
    );
    assert.doesNotMatch(widget, /data-settings-tab="(?:notifications|sessions)"/);
    const chips = [...widget.matchAll(/data-now-chip="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(chips, ["limits"]);
    const chip = widget.match(/<a\b[^>]*data-now-chip="limits"[^>]*>[^<]*<\/a>/);
    assert.ok(chip);
    assert.match(chip[0], /href="\/settings\/limits"/);
    assert.match(chip[0], /UNKNOWN/);
    assert.doesNotMatch(chip[0], /contenteditable|class="[^"]*\bok\b/);
    assert.doesNotMatch(chip[0], /<input/);
    const panelStart = widget.indexOf('id="view-limits"');
    const panelEnd = widget.indexOf('id="view-danger"');
    assert.ok(panelStart !== -1 && panelEnd > panelStart);
    const panel = widget.slice(panelStart, panelEnd);
    assert.match(panel, /Enforced now/);
    assert.match(panel, /No quota set/);
    assert.match(panel, /No hard stop/);
    assert.match(panel, /UNKNOWN/);
    assert.match(panel, /href="\/settings\/limits"/);
    assert.doesNotMatch(panel, /sessionStorage|Bearer/);
  });
});

describe("limits HTTP page", () => {
  it("serves the live page on loopback and hides it off loopback", async () => {
    const local = await createJarvisHttpApp({
      persistence: persistence(),
      providerName: "json",
      config: config(),
      credentialsRuntime: credentials("127.0.0.1"),
      logger: false,
    });
    openApps.push(local);
    const page = await local.inject({ method: "GET", url: "/settings/limits" });
    assert.equal(page.statusCode, 200);
    assert.match(page.headers["content-type"] ?? "", /text\/html/);
    assert.equal(page.headers["cache-control"], "no-store");
    assert.match(page.body, /Enforced now/);
    assert.match(page.body, /HTTP request rate \(per caller\)/);
    assert.match(page.body, /data-chip="OK"/);
    assert.match(page.body, /No hard stop/);
    assert.equal(page.body.includes("limits-service-token-value"), false);
    assert.doesNotMatch(page.body, /sessionStorage/);

    const remote = await createJarvisHttpApp({
      persistence: persistence(),
      providerName: "json",
      config: config(),
      credentialsRuntime: credentials("10.1.1.1"),
      logger: false,
    });
    openApps.push(remote);
    const hidden = await remote.inject({ method: "GET", url: "/settings/limits" });
    assert.equal(hidden.statusCode, 404);
    assert.equal(hidden.body.includes("limits-service-token-value"), false);
  });
});

describe("limits NOW chip on the HUD", () => {
  it("rides on the loopback HUD snapshot from the live limits", async () => {
    const app = await createJarvisHttpApp({
      persistence: persistence(),
      providerName: "json",
      config: config(),
      credentialsRuntime: credentials("127.0.0.1"),
      logger: false,
    });
    openApps.push(app);
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/hud/snapshot",
      headers: { "sec-fetch-site": "same-origin" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().limits, { state: "OK", label: "Limits · OK" });
  });

  it("renders the chip text and state from the snapshot and leaves it alone without one", () => {
    const source = widget.match(/(function renderLimitsChip\(\)[^\n]*)/)?.[1];
    assert.ok(source);
    const attributes = new Map<string, string>();
    const chip = {
      textContent: "Limits · UNKNOWN",
      setAttribute: (name: string, value: string) => attributes.set(name, value),
    };
    const status = { textContent: "" };
    const elements: Record<string, unknown> = {
      "limits-now-chip": chip,
      "limits-settings-status": status,
    };
    const run = (limits: unknown) =>
      new Function("state", "byId", "text", `${source}; renderLimitsChip();`)(
        { limits },
        (id: string) => elements[id],
        (element: { textContent: string }, value: string) => {
          element.textContent = value;
        },
      );
    run(null);
    assert.equal(chip.textContent, "Limits · UNKNOWN");
    run({ state: "STOPPED", label: "Limits · STOPPED" });
    assert.equal(chip.textContent, "Limits · STOPPED");
    assert.equal(attributes.get("data-state"), "STOPPED");
    assert.match(status.textContent, /Limits · STOPPED: the worst of the limits enforced now/);
  });
});

describe("neighbouring settings tabs", () => {
  it("keeps Limits between Persistence and Danger on Credentials and Danger", () => {
    const credentialsPage = renderCredentialsPage(credentials("127.0.0.1").pageModel);
    assert.deepEqual(tabLabels(credentialsPage), [
      "General",
      "Credentials",
      "Persistence",
      "Limits",
      "Danger zone",
    ]);
    const dangerPage = renderDangerZonePage(
      buildDangerZoneModel({
        provider: "json",
        facts: {
          serviceOverlap: "off",
          serviceFingerprint: null,
          approvalOverlap: "off",
          approvalFingerprint: null,
          deliveryConfigured: false,
          deliveryOverlap: "off",
          deliveryFingerprint: null,
          lastVerify: "not-run",
        },
        verifiedBackup: null,
        dataDir: "/tmp/jarvis-data",
        credentialsEndOverlapHref: "/settings/danger#end-service-overlap",
      }),
    );
    assert.deepEqual(tabLabels(dangerPage), [
      "General",
      "Credentials",
      "Persistence",
      "Limits",
      "Danger zone",
    ]);
  });
});
