import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const localDaySource = widget.match(/function localDay\(ms\) \{[^\n]*/)?.[0];
const source = widget.match(
  /(const QUOTE_CHASE_AFTER_DAYS = 7;[\s\S]*?function renderQuoteChase\(now\) \{[\s\S]*?\n {8}\})/,
)?.[1];

// Noon local time, so day arithmetic is stable in any test machine zone.
const NOW = new Date(2026, 11, 2, 12, 0, 0).getTime();
const DAY = 86_400_000;

type Info = { label: string; state: string; daysSinceSent: number | null } | null;
type Api = {
  quoteFollowUpInfo(quote: unknown, now: number): Info;
  quotesToChase(quotes: unknown, now: number): number;
  renderQuoteChase(now: number): number;
};

function load(state: Record<string, unknown>) {
  assert.ok(localDaySource && source, "quote follow-up helpers not found in the bundled HUD");
  const banner = { hidden: true, textContent: "" };
  const byId = (id: string) => (id === "today-quotes" ? banner : null);
  const text = (el: { textContent: string } | null, value: unknown) => {
    if (el) el.textContent = String(value);
  };
  const api = new Function(
    "state",
    "byId",
    "text",
    `${localDaySource}\n${source}\nreturn { quoteFollowUpInfo, quotesToChase, renderQuoteChase };`,
  )(state, byId, text) as Api;
  return { api, banner };
}

const open = (overrides: Record<string, unknown> = {}) => ({
  quoteId: "q",
  number: "Q-1",
  revisionStatus: "finalized",
  commercialStatus: "open",
  total: 100,
  ...overrides,
});
const sent = (daysAgo: number) => ({
  at: new Date(NOW - daysAgo * DAY).toISOString(),
  to: "c@example.com",
  source: "jarvis",
});
const dayFromNow = (days: number) => {
  const at = new Date(NOW + days * DAY);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
};

describe("HUD quote follow-up", () => {
  it("labels open quotes by how long ago they were sent, and flags a chase after 7 days", () => {
    const { api } = load({});
    assert.deepEqual(api.quoteFollowUpInfo(open({ sent: sent(9) }), NOW), {
      label: "CHASE · SENT 9 D AGO",
      state: "due",
      daysSinceSent: 9,
    });
    assert.equal(api.quoteFollowUpInfo(open({ sent: sent(3) }), NOW)?.label, "SENT 3 D AGO");
    assert.equal(api.quoteFollowUpInfo(open({ sent: sent(0) }), NOW)?.label, "SENT TODAY");
    assert.deepEqual(api.quoteFollowUpInfo(open(), NOW), {
      label: "NOT SENT",
      state: "unsent",
      daysSinceSent: null,
    });
  });

  it("adds an expiry warning within 7 days", () => {
    const { api } = load({});
    const today = api.quoteFollowUpInfo(open({ validUntil: dayFromNow(0) }), NOW);
    assert.equal(today?.label, "NOT SENT · EXPIRES TODAY");
    assert.equal(today?.state, "expiring");
    const soon = api.quoteFollowUpInfo(open({ sent: sent(2), validUntil: dayFromNow(3) }), NOW);
    assert.match(soon?.label ?? "", /^SENT 2 D AGO · EXPIRES \d+ [A-Z]{3}$/);
    assert.equal(api.quoteFollowUpInfo(open({ validUntil: dayFromNow(8) }), NOW)?.state, "unsent");
    assert.equal(api.quoteFollowUpInfo(open({ validUntil: dayFromNow(-1) }), NOW)?.state, "unsent");
  });

  it("ignores drafts and answered quotes", () => {
    const { api } = load({});
    assert.equal(
      api.quoteFollowUpInfo(open({ revisionStatus: "draft", sent: sent(9) }), NOW),
      null,
    );
    assert.equal(
      api.quoteFollowUpInfo(open({ commercialStatus: "accepted", sent: sent(9) }), NOW),
      null,
    );
  });

  it("shows the Today line only when quotes are due", () => {
    const state = {
      quoteRegisterStatus: "ready",
      quotes: [
        open({ sent: sent(9) }),
        open({ quoteId: "b", sent: sent(12) }),
        open({ sent: sent(1) }),
      ],
    };
    const { api, banner } = load(state);
    assert.equal(api.renderQuoteChase(NOW), 2);
    assert.equal(banner.hidden, false);
    assert.equal(banner.textContent, "2 quotes to chase");
    state.quotes = [open({ sent: sent(1) })];
    assert.equal(api.renderQuoteChase(NOW), 0);
    assert.equal(banner.hidden, true);
  });

  it("never claims quotes to chase when the register is unavailable", () => {
    const { api, banner } = load({
      quoteRegisterStatus: "unavailable",
      quotes: [open({ sent: sent(9) })],
    });
    assert.equal(api.renderQuoteChase(NOW), 0);
    assert.equal(banner.hidden, true);
  });

  it("has the Today button and amber row styling in the page", () => {
    assert.match(widget, /id="today-quotes" hidden/);
    assert.match(widget, /\.compact-row\[data-follow-up="due"\] small/);
  });
});
