import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { HUD_DIR } from "../src/mcp/hud/bundle.mjs";

const piece = readFileSync(new URL("scripts/12-spoken-reply.js", HUD_DIR), "utf8");
const block = piece.slice(
  piece.indexOf("var NOLAN_LOUDNESS"),
  piece.indexOf("// Speaks a reply handed over in pieces"),
);
type Window = { OfflineAudioContext?: unknown; Blob?: typeof Blob };
function load(window: Window) {
  return new Function(
    "window",
    "voiceWav",
    `${block}; return { evenGain: evenGain, evenVoice: evenVoice };`,
  )(window, (samples: Float32Array) => samples.buffer) as {
    evenGain(samples: Float32Array, rate: number): number;
    evenVoice(blob: Blob): Promise<Blob>;
  };
}
const RATE = 44100;
function tone(amplitude: number, silence = 0): Float32Array {
  const samples = new Float32Array(RATE);
  for (let i = Math.round(RATE * silence); i < RATE; i += 1)
    samples[i] = amplitude * Math.sin((i * 2 * Math.PI * 200) / RATE);
  return samples;
}

describe("NOLAN's even voice", () => {
  const { evenGain } = load({});

  it("brings a quiet and a loud sentence to the same loudness, pauses or not", () => {
    const quiet = 0.08 * evenGain(tone(0.08), RATE);
    const loud = 0.3 * evenGain(tone(0.3), RATE);
    const paused = 0.08 * evenGain(tone(0.08, 0.6), RATE);
    assert.ok(Math.abs(quiet - loud) < 0.002, `${quiet} and ${loud}`);
    assert.ok(Math.abs(quiet - paused) < 0.004, `${quiet} and ${paused}`);
  });

  it("never pushes a peak into distortion, and leaves silence alone", () => {
    const spiky = tone(0.05);
    spiky[500] = 0.8;
    assert.ok(0.8 * evenGain(spiky, RATE) <= 0.971);
    assert.equal(evenGain(new Float32Array(RATE), RATE), 1);
  });

  it("plays the clip as it came when the browser cannot decode it", async () => {
    const clip = new Blob(["mp3"], { type: "audio/mpeg" });
    assert.equal(await load({}).evenVoice(clip), clip);
    class Broken {
      decodeAudioData(_bytes: ArrayBuffer, _done: unknown, fail: (error: Error) => void) {
        fail(new Error("not audio"));
      }
    }
    assert.equal(await load({ OfflineAudioContext: Broken, Blob }).evenVoice(clip), clip);
  });

  it("hands back a WAV at the even loudness", async () => {
    class Decoder {
      decodeAudioData(_bytes: ArrayBuffer, done: (sound: unknown) => void) {
        done({ sampleRate: RATE, getChannelData: () => tone(0.08) });
      }
    }
    const even = await load({ OfflineAudioContext: Decoder, Blob }).evenVoice(new Blob(["mp3"]));
    assert.equal(even.type, "audio/wav");
    const samples = new Float32Array(await even.arrayBuffer());
    const peak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
    assert.ok(Math.abs(peak - 0.12 * Math.SQRT2) < 0.003, String(peak));
  });
});
