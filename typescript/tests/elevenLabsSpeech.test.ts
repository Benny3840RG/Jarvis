import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ELEVENLABS_MODEL_ID,
  SPEECH_CALLS_PER_HOUR,
  createElevenLabsSpeech,
  createElevenLabsSpeechFromEnv,
  type SpeechFetch,
} from "../src/voice/elevenLabsSpeech.js";

const VOICE = "o9x3AEQnAm0kMRpZxPO2";
const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]).buffer;

type Call = { url: string; headers: Record<string, string>; body: unknown };

function fakeFetch(calls: Call[], status = 200): SpeechFetch {
  return async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: status === 200, status, arrayBuffer: async () => AUDIO };
  };
}

describe("NOLAN's ElevenLabs voice", () => {
  it("sends only the text, to the fixed ElevenLabs origin, in the configured voice", async () => {
    const calls: Call[] = [];
    const speech = createElevenLabsSpeech({
      apiKey: "key",
      voiceId: VOICE,
      fetch: fakeFetch(calls),
    });
    const result = await speech.synthesize("  G'day   Benny.  ");
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.contentType, "audio/mpeg");
    assert.equal(result.ok && result.audio.length, 6);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0]!.url,
      `https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=mp3_44100_128`,
    );
    assert.equal(calls[0]!.headers["xi-api-key"], "key");
    assert.deepEqual(calls[0]!.body, { text: "G'day Benny.", model_id: ELEVENLABS_MODEL_ID });
    assert.equal(ELEVENLABS_MODEL_ID, "eleven_v4_turbo", "the model the owner chose by ear");
  });

  it("serves a repeated phrase from cache without another call", async () => {
    const calls: Call[] = [];
    const speech = createElevenLabsSpeech({
      apiKey: "key",
      voiceId: VOICE,
      fetch: fakeFetch(calls),
    });
    await speech.synthesize("Speech output test.");
    const again = await speech.synthesize("Speech output test.");
    assert.equal(again.ok && again.cached, true);
    assert.equal(calls.length, 1);
  });

  it("refuses empty or over-long text without calling ElevenLabs", async () => {
    const calls: Call[] = [];
    const speech = createElevenLabsSpeech({
      apiKey: "key",
      voiceId: VOICE,
      fetch: fakeFetch(calls),
    });
    assert.deepEqual(await speech.synthesize("   "), { ok: false, reason: "empty" });
    assert.deepEqual(await speech.synthesize("x".repeat(901)), { ok: false, reason: "too-long" });
    assert.equal(calls.length, 0);
  });

  it("caps calls per hour and frees them as the hour rolls on", async () => {
    const calls: Call[] = [];
    let now = 0;
    const speech = createElevenLabsSpeech({
      apiKey: "key",
      voiceId: VOICE,
      fetch: fakeFetch(calls),
      now: () => now,
    });
    for (let index = 0; index < SPEECH_CALLS_PER_HOUR; index += 1) {
      assert.equal((await speech.synthesize(`line ${index}`)).ok, true);
    }
    assert.deepEqual(await speech.synthesize("one more"), { ok: false, reason: "rate-limited" });
    now = 60 * 60 * 1000;
    assert.equal((await speech.synthesize("one more")).ok, true);
  });

  it("reports a refused or failed provider call as provider-failed and caches nothing", async () => {
    const calls: Call[] = [];
    const speech = createElevenLabsSpeech({
      apiKey: "key",
      voiceId: VOICE,
      fetch: fakeFetch(calls, 401),
    });
    assert.deepEqual(await speech.synthesize("Hello"), { ok: false, reason: "provider-failed" });
    assert.deepEqual(await speech.synthesize("Hello"), { ok: false, reason: "provider-failed" });
    assert.equal(calls.length, 2);
    const throwing = createElevenLabsSpeech({
      apiKey: "key",
      voiceId: VOICE,
      fetch: async () => {
        throw new Error("offline");
      },
    });
    assert.deepEqual(await throwing.synthesize("Hello"), { ok: false, reason: "provider-failed" });
  });

  it("is off without both a key and a valid voice id", () => {
    assert.equal(createElevenLabsSpeechFromEnv({}), null);
    assert.equal(createElevenLabsSpeechFromEnv({ ELEVENLABS_API_KEY: "key" }), null);
    assert.equal(createElevenLabsSpeechFromEnv({ JARVIS_ELEVENLABS_VOICE_ID: VOICE }), null);
    assert.equal(
      createElevenLabsSpeechFromEnv({
        ELEVENLABS_API_KEY: "key",
        JARVIS_ELEVENLABS_VOICE_ID: "bad id",
      }),
      null,
    );
    const speech = createElevenLabsSpeechFromEnv({
      ELEVENLABS_API_KEY: "key",
      JARVIS_ELEVENLABS_VOICE_ID: VOICE,
    });
    assert.equal(speech?.voiceId, VOICE);
  });
});
