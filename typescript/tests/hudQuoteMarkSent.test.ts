import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const localDaySource = widget.match(/function localDay\(ms\) \{[^\n]*/)?.[0];
const helpers = widget.match(
  /(function quoteSendDay\(ms\) \{[\s\S]*?function quoteSendInstant\(day, now\) \{[\s\S]*?\n {8}\})/,
)?.[1];

type Api = {
  quoteSendStatus(quote: unknown, summary: unknown): string;
  quoteSendInstant(day: string, now: number): string;
};

function load(): Api {
  assert.ok(localDaySource && helpers, "Mark as sent helpers not found in the bundled HUD");
  return new Function(
    `${localDaySource}\n${helpers}\nreturn { quoteSendStatus, quoteSendInstant };`,
  )() as Api;
}

const NOW = new Date(2026, 11, 2, 15, 30, 0).getTime();

describe("HUD quote inspector: Mark as sent", () => {
  it("says who recorded the send, or that there is none", () => {
    const api = load();
    const sentAt = new Date(2026, 10, 23, 10, 0, 0).getTime();
    assert.match(
      api.quoteSendStatus({ revision: { externalSend: { recipient: "Smith", sentAt } } }, null),
      /^Marked sent by hand to Smith on 23 Nov\.?$/,
    );
    assert.match(
      api.quoteSendStatus(
        { revision: {} },
        { sent: { source: "jarvis", to: "smith@example.com", at: new Date(sentAt).toISOString() } },
      ),
      /^Jarvis sent it to smith@example\.com on 23 Nov\.?$/,
    );
    assert.equal(
      api.quoteSendStatus({ revision: {} }, { sent: undefined }),
      "No send on record. Follow-up starts once it is marked sent.",
    );
  });

  it("uses now for today and midday local time for an earlier day", () => {
    const api = load();
    assert.equal(api.quoteSendInstant("2026-12-02", NOW), new Date(NOW).toISOString());
    assert.equal(api.quoteSendInstant("", NOW), new Date(NOW).toISOString());
    assert.equal(
      api.quoteSendInstant("2026-11-25", NOW),
      new Date(2026, 10, 25, 12, 0, 0).toISOString(),
    );
  });

  it("has the inspector form, hidden until a finalized open quote is open on /hud", () => {
    assert.match(widget, /id="quote-send" hidden/);
    assert.match(widget, /id="quote-send-form"/);
    assert.match(widget, /id="quote-send-clear"[^>]*hidden/);
  });
});
