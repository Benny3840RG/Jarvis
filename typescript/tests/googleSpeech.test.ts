import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SPEECH_CALLS_PER_HOUR, type SpeechFetch } from "../src/voice/elevenLabsSpeech.js";
import {
  GOOGLE_DEFAULT_VOICE,
  createGoogleSpeech,
  createGoogleSpeechFromEnv,
} from "../src/voice/googleSpeech.js";
import { createNolanSpeechFromEnv } from "../src/voice/nolanSpeech.js";

const MP3 = Buffer.from([0x49, 0x44, 0x33, 1, 2, 3]);

type Call = { url: string; headers: Record<string, string>; body: unknown };

function jsonBody(value: unknown): ArrayBuffer {
  const bytes = Buffer.from(JSON.stringify(value), "utf8");
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function fakeFetch(
  calls: Call[],
  status = 200,
  payload: unknown = { audioContent: MP3.toString("base64") },
): SpeechFetch {
  return async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: status === 200, status, arrayBuffer: async () => jsonBody(payload) };
  };
}

describe("NOLAN's Google voice", () => {
  it("sends only the text and voice to the fixed Google origin, key in a header", async () => {
    const calls: Call[] = [];
    const speech = createGoogleSpeech({
      apiKey: "key",
      voiceName: "en-AU-Chirp3-HD-Puck",
      fetch: fakeFetch(calls),
    });
    assert.equal(speech.provider, "google");
    const result = await speech.synthesize("  G'day   Benny.  ");
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.contentType, "audio/mpeg");
    assert.deepEqual(result.ok && result.audio, MP3);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://texttospeech.googleapis.com/v1/text:synthesize");
    assert.equal(calls[0]!.headers["x-goog-api-key"], "key");
    assert.deepEqual(calls[0]!.body, {
      input: { text: "G'day Benny." },
      voice: { languageCode: "en-AU", name: "en-AU-Chirp3-HD-Puck" },
      audioConfig: { audioEncoding: "MP3" },
    });
  });

  it("defaults to an Australian Chirp 3 HD voice", () => {
    assert.match(GOOGLE_DEFAULT_VOICE, /^en-AU-Chirp3-HD-/);
    assert.equal(createGoogleSpeech({ apiKey: "key" }).voiceId, GOOGLE_DEFAULT_VOICE);
  });

  it("serves a repeated phrase from cache without another call", async () => {
    const calls: Call[] = [];
    const speech = createGoogleSpeech({ apiKey: "key", fetch: fakeFetch(calls) });
    await speech.synthesize("Speech output test.");
    const again = await speech.synthesize("Speech output test.");
    assert.equal(again.ok && again.cached, true);
    assert.equal(calls.length, 1);
  });

  it("refuses empty or over-long text without calling Google", async () => {
    const calls: Call[] = [];
    const speech = createGoogleSpeech({ apiKey: "key", fetch: fakeFetch(calls) });
    assert.deepEqual(await speech.synthesize("   "), { ok: false, reason: "empty" });
    assert.deepEqual(await speech.synthesize("x".repeat(901)), { ok: false, reason: "too-long" });
    assert.equal(calls.length, 0);
  });

  it("caps calls per hour and frees them as the hour rolls on", async () => {
    const calls: Call[] = [];
    let now = 0;
    const speech = createGoogleSpeech({ apiKey: "key", fetch: fakeFetch(calls), now: () => now });
    for (let index = 0; index < SPEECH_CALLS_PER_HOUR; index += 1) {
      assert.equal((await speech.synthesize(`line ${index}`)).ok, true);
    }
    assert.deepEqual(await speech.synthesize("one more"), { ok: false, reason: "rate-limited" });
    now = 60 * 60 * 1000;
    assert.equal((await speech.synthesize("one more")).ok, true);
  });

  it("reports refusals, missing audio and network errors as provider-failed", async () => {
    const calls: Call[] = [];
    const refused = createGoogleSpeech({ apiKey: "key", fetch: fakeFetch(calls, 403) });
    assert.deepEqual(await refused.synthesize("Hello"), { ok: false, reason: "provider-failed" });
    assert.deepEqual(await refused.synthesize("Hello"), { ok: false, reason: "provider-failed" });
    assert.equal(calls.length, 2);
    const empty = createGoogleSpeech({ apiKey: "key", fetch: fakeFetch([], 200, {}) });
    assert.deepEqual(await empty.synthesize("Hello"), { ok: false, reason: "provider-failed" });
    const throwing = createGoogleSpeech({
      apiKey: "key",
      fetch: async () => {
        throw new Error("offline");
      },
    });
    assert.deepEqual(await throwing.synthesize("Hello"), { ok: false, reason: "provider-failed" });
  });

  it("is off without a key or with a malformed voice name", () => {
    assert.equal(createGoogleSpeechFromEnv({}), null);
    assert.equal(createGoogleSpeechFromEnv({ GOOGLE_API_KEY: "general-key" }), null);
    assert.equal(
      createGoogleSpeechFromEnv({
        JARVIS_GOOGLE_TTS_API_KEY: "key",
        JARVIS_GOOGLE_TTS_VOICE: "bad voice",
      }),
      null,
    );
    const speech = createGoogleSpeechFromEnv({
      JARVIS_GOOGLE_TTS_API_KEY: "key",
      JARVIS_GOOGLE_TTS_VOICE: "en-AU-Chirp3-HD-Fenrir",
    });
    assert.equal(speech?.voiceId, "en-AU-Chirp3-HD-Fenrir");
  });
});

describe("choosing NOLAN's voice", () => {
  const eleven = {
    ELEVENLABS_API_KEY: "eleven-key",
    JARVIS_ELEVENLABS_VOICE_ID: "o9x3AEQnAm0kMRpZxPO2",
  };
  const google = { JARVIS_GOOGLE_TTS_API_KEY: "google-key" };

  it("prefers Google when both are configured and nothing is chosen", () => {
    assert.equal(createNolanSpeechFromEnv({ ...eleven, ...google })?.provider, "google");
  });

  it("falls back to ElevenLabs, then to none", () => {
    assert.equal(createNolanSpeechFromEnv(eleven)?.provider, "elevenlabs");
    assert.equal(createNolanSpeechFromEnv({}), null);
  });

  it("honours an explicit choice, without silently switching provider", () => {
    assert.equal(
      createNolanSpeechFromEnv({ ...eleven, ...google, JARVIS_SPEECH_PROVIDER: "elevenlabs" })
        ?.provider,
      "elevenlabs",
    );
    assert.equal(createNolanSpeechFromEnv({ ...eleven, JARVIS_SPEECH_PROVIDER: "google" }), null);
  });
});
