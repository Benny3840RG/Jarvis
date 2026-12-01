import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();
const fidelityStyle = widget.match(/<style id="console-02-fidelity">([\s\S]*?)<\/style>/)?.[1];

describe("Console 02 presentation regressions", () => {
  it("keeps the added glass and ornament layers non-interactive", () => {
    assert.ok(fidelityStyle, "Console 02 fidelity stylesheet is missing");
    assert.match(widget, /<div class="crt-glass" aria-hidden="true"><\/div>/);
    assert.match(fidelityStyle, /\.crt-glass\s*\{[^}]*pointer-events:\s*none\s*;/);
    assert.match(fidelityStyle, /\.ornament\s*\{[^}]*pointer-events:\s*none\s*;/);
  });

  it("disables decorative core animation with reduced motion", () => {
    assert.ok(fidelityStyle, "Console 02 fidelity stylesheet is missing");
    assert.match(
      fidelityStyle,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.core-rings[^}]*animation:\s*none\s*!important/,
    );
  });

  it("labels decorative charts instead of presenting invented readings", () => {
    assert.doesNotMatch(widget, /class="ornament"|>ORNAMENT</);
    assert.doesNotMatch(widget, /Ornament traces are not a reading\./);
    assert.match(widget, /Reminders and booked jobs due each day for the next 7 days/);
    assert.match(widget, /How long NOLAN takes to answer a health check/);
    assert.doesNotMatch(widget, /The wave is ornament, not a signal\./);
    assert.match(widget, /id="predictor-state">UNKNOWN<\/p>/);
    assert.match(widget, /id="waveform-state">No waveform signal\.<\/p>/);
    assert.match(widget, /id="predictor-line" points=""/);
  });
});
