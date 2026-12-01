import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const script = readFileSync(new URL("../src/mcp/hud/script.js", import.meta.url), "utf8");

function tableKeys(name: string): Set<string> {
  const start = script.indexOf(`const ${name} = {`);
  assert.ok(start >= 0, `${name} is missing`);
  const body = script.slice(start, script.indexOf("\n        };", start));
  return new Set([...body.matchAll(/^\s{10}([a-z_]+): \(/gm)].map((match) => match[1] as string));
}

// Tools the browser page (/hud) deliberately leaves to the token-guarded MCP
// path. Their buttons are hidden on /hud, so none of them is a dead control.
const MCP_ONLY = new Set(["run_persistence_settings_action"]);

describe("browser HUD bridge", () => {
  it("routes every tool the HUD calls, so no button is dead on /hud", () => {
    const called = new Set<string>();
    for (const match of script.matchAll(/callTool\("([a-z_]+)"/g)) called.add(match[1] as string);
    for (const match of script.matchAll(/name: "([a-z_]+)"/g)) called.add(match[1] as string);
    const routed = new Set([
      "show_jarvis_dashboard",
      ...tableKeys("HUD_HTTP_WRITES"),
      ...tableKeys("HUD_HTTP_READS"),
    ]);
    const dead = [...called].filter((name) => !routed.has(name) && !MCP_ONLY.has(name));
    assert.deepEqual(dead, []);
  });

  it("hides the backup and restore buttons on /hud instead of leaving them dead", () => {
    assert.match(
      script,
      /location\.pathname === "\/hud"\) \{ const card = byId\("persistence-backup-card"\)/,
    );
  });

  it("fills the Focus dials from live status rather than a fixed UNKNOWN", () => {
    assert.doesNotMatch(
      script,
      /\["host", "mem", "store", "link"\]\.forEach\(\(name\) => text\(byId\("dial-" \+ name\), "UNKNOWN"\)\)/,
    );
    assert.match(
      script,
      /text\(byId\("dial-store"\), provider \? dialWord\(provider\.reachability\)/,
    );
  });

  it("puts Delete on tasks and Dismiss on reminders, each needing a second tap", () => {
    assert.match(script, /text\(button, "Sure\?"\)/);
    assert.match(
      script,
      /li\.appendChild\(rowActions\(done, deleteTaskButton\(task, "today-done"\)\)\)/,
    );
    assert.match(script, /li\.appendChild\(dismissReminderButton\(reminder, "today-done"\)\)/);
    assert.match(script, /rowActions\(chip, dismissReminderButton\(reminder\)\)/);
    assert.match(script, /deleteTaskButton\(task\)\)\); return row; \}/);
  });
});
