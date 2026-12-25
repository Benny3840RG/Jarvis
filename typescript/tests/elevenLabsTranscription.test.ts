import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  TRANSCRIPTION_CALLS_PER_HOUR,
  TRANSCRIPTION_MAX_BYTES,
  createElevenLabsTranscription,
  createElevenLabsTranscriptionFromEnv,
  recordingSeconds,
  type TranscriptionFetch,
} from "../src/voice/elevenLabsTranscription.js";

function wav(seconds: number, rate = 16_000): Buffer {
  const data = Math.round(seconds * rate) * 2;
  const file = Buffer.alloc(44 + data);
  file.write("RIFF", 0, "latin1");
  file.writeUInt32LE(36 + data, 4);
  file.write("WAVEfmt ", 8, "latin1");
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36, "latin1");
  file.writeUInt32LE(data, 40);
  return file;
}

type Call = { url: string; headers: Record<string, string>; body: FormData };

function fake(calls: Call[], data: unknown = { text: " What's on \n today? " }, status = 200) {
  const fetch: TranscriptionFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    return { ok: status === 200, status, json: async () => data };
  };
  return fetch;
}

describe("turning a phone recording into text", () => {
  it("sends only the recording to the fixed ElevenLabs origin", async () => {
    const calls: Call[] = [];
    const heard = await createElevenLabsTranscription({
      apiKey: "key",
      fetch: fake(calls),
    }).transcribe(wav(2));
    assert.deepEqual(heard, { ok: true, text: "What's on today?", seconds: 2 });
    assert.equal(calls[0]!.url, "https://api.elevenlabs.io/v1/speech-to-text");
    assert.equal(calls[0]!.headers["xi-api-key"], "key");
    assert.deepEqual(
      [...calls[0]!.body.keys()].sort(),
      ["file", "language_code", "model_id", "tag_audio_events", "timestamps_granularity"].sort(),
    );
    assert.equal((calls[0]!.body.get("file") as Blob).size, 44 + 64_000);
  });

  it("refuses anything that is not a short 16-bit mono recording, without a call", async () => {
    const calls: Call[] = [];
    const service = createElevenLabsTranscription({ apiKey: "key", fetch: fake(calls) });
    const stereo = wav(1);
    stereo.writeUInt16LE(2, 22);
    const lying = wav(1);
    lying.writeUInt32LE(999, 40);
    for (const bad of [Buffer.alloc(0), Buffer.from("hello"), stereo, lying, wav(1, 48_000)]) {
      assert.deepEqual(await service.transcribe(bad), { ok: false, reason: "not-a-recording" });
    }
    assert.equal(recordingSeconds(wav(TRANSCRIPTION_MAX_BYTES / 32_000 + 1)), null);
    assert.equal(calls.length, 0);
  });

  it("caps the calls and the minutes in an hour, then lets them back in", async () => {
    let at = 0;
    const calls: Call[] = [];
    const make = () =>
      createElevenLabsTranscription({ apiKey: "key", fetch: fake(calls), now: () => at });
    const short = make();
    for (let i = 0; i < TRANSCRIPTION_CALLS_PER_HOUR; i += 1)
      assert.equal((await short.transcribe(wav(0.1))).ok, true);
    assert.deepEqual(await short.transcribe(wav(0.1)), { ok: false, reason: "rate-limited" });
    const long = make();
    for (let i = 0; i < 75; i += 1) assert.equal((await long.transcribe(wav(24))).ok, true);
    assert.deepEqual(await long.transcribe(wav(24)), { ok: false, reason: "rate-limited" });
    at = 60 * 60 * 1000;
    assert.equal((await long.transcribe(wav(24))).ok, true);
  });

  it("reports a provider failure instead of guessing", async () => {
    for (const fetch of [
      fake([], {}, 401),
      fake([], { nope: 1 }),
      (async () => {
        throw new Error("offline");
      }) as TranscriptionFetch,
    ]) {
      const result = await createElevenLabsTranscription({ apiKey: "key", fetch }).transcribe(
        wav(1),
      );
      assert.equal(result.ok, false);
      assert.equal(!result.ok && result.reason, "provider-failed");
    }
  });

  it("is off without a key", () => {
    assert.equal(createElevenLabsTranscriptionFromEnv({}), null);
    assert.ok(createElevenLabsTranscriptionFromEnv({ ELEVENLABS_API_KEY: "key" }));
  });
});
