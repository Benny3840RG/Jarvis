import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";

import {
  JarvisVoiceClient,
  JarvisVoiceError,
  type SatelliteFetch,
} from "../src/voice/satellite/jarvisVoiceClient.js";
import {
  bytesToMs,
  encodeWav,
  frameLevelDbfs,
  msToBytes,
  SAMPLE_RATE,
  SILENCE_DBFS,
} from "../src/voice/satellite/pcm.js";
import { VoiceSatellite, type SatelliteEvent } from "../src/voice/satellite/satellite.js";
import { isLoopbackHost, readSatelliteConfig } from "../src/voice/satellite/satelliteConfig.js";
import { SpeechSegmenter } from "../src/voice/satellite/speechSegmenter.js";
import { spokenReplyFor, UNREACHABLE_REPLY } from "../src/voice/satellite/spokenReply.js";
import {
  CommandAudioSource,
  CommandSpeaker,
  defaultCaptureCommand,
  type CaptureProcess,
} from "../src/voice/satellite/systemAudio.js";
import { matchWakePhrase, tidyRecognisedText } from "../src/voice/satellite/wakePhrase.js";
import {
  TranscriberError,
  WhisperServerTranscriber,
  type TranscriberFetch,
} from "../src/voice/satellite/whisperTranscriber.js";

/** A sine tone at the given peak amplitude (0..1), as 16 kHz mono PCM. */
function tone(ms: number, amplitude: number, hz = 220): Buffer {
  const samples = Math.round((ms * SAMPLE_RATE) / 1000);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE) * amplitude * 32767);
    pcm.writeInt16LE(value, i * 2);
  }
  return pcm;
}

/** Low background hiss (deterministic), about -60 dBFS. */
function hiss(ms: number): Buffer {
  const samples = Math.round((ms * SAMPLE_RATE) / 1000);
  const pcm = Buffer.alloc(samples * 2);
  let seed = 7;
  for (let i = 0; i < samples; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    pcm.writeInt16LE(((seed % 61) - 30) | 0, i * 2);
  }
  return pcm;
}

function feed(segmenter: SpeechSegmenter, audio: Buffer, chunkBytes = 1234): Buffer[] {
  const out: Buffer[] = [];
  for (let offset = 0; offset < audio.length; offset += chunkBytes) {
    out.push(...segmenter.push(audio.subarray(offset, offset + chunkBytes)));
  }
  return out;
}

describe("voice satellite — PCM helpers", () => {
  it("reports silence at the floor and a full-scale tone near 0 dBFS", () => {
    assert.equal(frameLevelDbfs(Buffer.alloc(0)), SILENCE_DBFS);
    assert.equal(frameLevelDbfs(Buffer.alloc(960)), SILENCE_DBFS);
    const level = frameLevelDbfs(tone(30, 1));
    assert.ok(level > -4 && level <= 0, `full-scale sine RMS is about -3 dBFS, got ${level}`);
    const quiet = frameLevelDbfs(tone(30, 0.01));
    assert.ok(quiet > -46 && quiet < -40, `1% sine is about -43 dBFS, got ${quiet}`);
  });

  it("converts between milliseconds and bytes at 16 kHz mono 16-bit", () => {
    assert.equal(msToBytes(1000), 32_000);
    assert.equal(msToBytes(30), 960);
    assert.equal(bytesToMs(32_000), 1000);
  });

  it("wraps PCM in a valid mono 16-bit WAV header", () => {
    const pcm = tone(100, 0.5);
    const wav = encodeWav(pcm);
    assert.equal(wav.length, 44 + pcm.length);
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.readUInt32LE(4), 36 + pcm.length);
    assert.equal(wav.toString("ascii", 8, 12), "WAVE");
    assert.equal(wav.readUInt16LE(20), 1);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 16_000);
    assert.equal(wav.readUInt32LE(28), 32_000);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.toString("ascii", 36, 40), "data");
    assert.equal(wav.readUInt32LE(40), pcm.length);
    assert.deepEqual(wav.subarray(44), pcm);
  });

  it("drops a trailing odd byte rather than writing a broken sample", () => {
    const wav = encodeWav(Buffer.from([1, 2, 3]));
    assert.equal(wav.readUInt32LE(40), 2);
    assert.equal(wav.length, 46);
  });
});

describe("voice satellite — speech segmenter", () => {
  it("returns nothing for a quiet room", () => {
    const segmenter = new SpeechSegmenter();
    assert.deepEqual(feed(segmenter, hiss(5000)), []);
    assert.equal(segmenter.speaking, false);
  });

  it("cuts one phrase from speech between silences, with pre-roll", () => {
    const segmenter = new SpeechSegmenter({ silenceMs: 600, preRollMs: 300 });
    const audio = Buffer.concat([hiss(1500), tone(800, 0.3), hiss(1200)]);
    const phrases = feed(segmenter, audio);
    assert.equal(phrases.length, 1);
    const ms = bytesToMs(phrases[0]!.length);
    // 800 ms of speech, up to 300 ms of pre-roll before it and the 600 ms of silence that ended it.
    assert.ok(ms >= 1300 && ms <= 1800, `phrase length ${ms} ms`);
    assert.equal(segmenter.speaking, false);
  });

  it('keeps a short pause inside one phrase ("Nolan … add a task")', () => {
    const segmenter = new SpeechSegmenter({ silenceMs: 900 });
    const audio = Buffer.concat([
      hiss(1000),
      tone(400, 0.3),
      hiss(500),
      tone(900, 0.3),
      hiss(1500),
    ]);
    assert.equal(feed(segmenter, audio).length, 1);
  });

  it("drops a click shorter than the minimum speech length", () => {
    const segmenter = new SpeechSegmenter({ minSpeechMs: 300 });
    const audio = Buffer.concat([hiss(1000), tone(120, 0.5), hiss(1500)]);
    assert.deepEqual(feed(segmenter, audio), []);
  });

  it("cuts off a phrase at the maximum length", () => {
    const segmenter = new SpeechSegmenter({ maxSegmentMs: 2000 });
    const phrases = feed(segmenter, Buffer.concat([hiss(500), tone(5000, 0.3)]));
    assert.ok(phrases.length >= 2);
    for (const phrase of phrases) assert.ok(bytesToMs(phrase.length) <= 2000);
  });

  it("gives the same result whatever size the audio chunks are", () => {
    const audio = Buffer.concat([hiss(1000), tone(700, 0.3), hiss(1200)]);
    const a = feed(new SpeechSegmenter(), audio, 320);
    const b = feed(new SpeechSegmenter(), audio, 7777);
    assert.equal(a.length, 1);
    assert.deepEqual(a, b);
  });

  it("ignores speech below the absolute floor even in a dead-silent room", () => {
    const segmenter = new SpeechSegmenter({ absoluteFloorDbfs: -40 });
    const audio = Buffer.concat([Buffer.alloc(msToBytes(1000)), tone(800, 0.005), hiss(1200)]);
    assert.deepEqual(feed(segmenter, audio), []);
  });

  it("reset drops a phrase in progress but keeps the noise floor", () => {
    const segmenter = new SpeechSegmenter();
    feed(segmenter, Buffer.concat([hiss(1000), tone(500, 0.3)]));
    assert.equal(segmenter.speaking, true);
    const floor = segmenter.noiseFloorDbfs;
    segmenter.reset();
    assert.equal(segmenter.speaking, false);
    assert.equal(segmenter.noiseFloorDbfs, floor);
    assert.deepEqual(feed(segmenter, hiss(2000)), []);
  });

  it("recovers quickly when the stream starts in the middle of speech", () => {
    // The first frame is speech, so the floor starts at the speech level. A short quiet gap
    // must be enough to bring it down so the next phrase is heard.
    const segmenter = new SpeechSegmenter();
    const audio = Buffer.concat([tone(600, 0.1), hiss(120), tone(800, 0.1), hiss(1200)]);
    assert.equal(feed(segmenter, audio).length, 1);
  });

  it("ends a phrase when the room gets louder partway through", () => {
    // A fan comes on during the phrase: steady noise well above the old floor must not
    // keep the phrase open until the 12 s cap.
    const segmenter = new SpeechSegmenter();
    const phrases = feed(segmenter, Buffer.concat([hiss(1000), tone(600, 0.3), tone(6000, 0.02)]));
    assert.equal(phrases.length, 1);
    const ms = bytesToMs(phrases[0]!.length);
    assert.ok(ms < 6000, `phrase length ${ms} ms`);
    assert.equal(segmenter.speaking, false);
  });

  it("keeps long, unbroken speech in one phrase", () => {
    // Speech rises and falls between syllables; that must never be taken for a louder room.
    const segmenter = new SpeechSegmenter();
    const syllables: Buffer[] = [];
    for (let i = 0; i < 12; i += 1) syllables.push(tone(200, 0.3), tone(200, 0.1));
    const phrases = feed(segmenter, Buffer.concat([hiss(1000), ...syllables, hiss(1500)]));
    assert.equal(phrases.length, 1);
    const ms = bytesToMs(phrases[0]!.length);
    assert.ok(ms >= 4800, `phrase length ${ms} ms`);
  });

  it("rejects a frame length that cannot hold a sample", () => {
    assert.throws(() => new SpeechSegmenter({ frameMs: 0 }));
    assert.throws(() => new SpeechSegmenter({ frameMs: 0.01 }));
  });
});

describe("voice satellite — wake phrase gate", () => {
  it("passes a command that starts with the wake word, without it", () => {
    assert.deepEqual(matchWakePhrase("Nolan, add a task, buy bar oil."), {
      status: "command",
      transcript: "add a task buy bar oil",
      heardTranscript: "Nolan add a task buy bar oil",
    });
  });

  it("accepts the legacy Jarvis wake word and one leading filler", () => {
    assert.deepEqual(matchWakePhrase("Hey Jarvis, any unpaid invoices?"), {
      status: "command",
      transcript: "any unpaid invoices",
      heardTranscript: "Jarvis any unpaid invoices",
    });
    assert.equal(matchWakePhrase("Okay Nolan, give me the rundown.").status, "command");
  });

  it("drops room talk that does not start with the wake word", () => {
    for (const text of [
      "I told Nolan to add a task.",
      "Pass me the bar oil.",
      "Nolanx add a task",
      "Nolan's ute is outside",
      "hey hey Nolan add a task",
      "",
      "[BLANK_AUDIO]",
    ]) {
      assert.deepEqual(matchWakePhrase(text), { status: "idle" }, text);
    }
  });

  it("reports the wake word on its own as awake, not as a command", () => {
    assert.deepEqual(matchWakePhrase("Nolan."), { status: "awake" });
    assert.deepEqual(matchWakePhrase("Hey Nolan?"), { status: "awake" });
    assert.deepEqual(matchWakePhrase("Nolan [BLANK_AUDIO]"), { status: "awake" });
    assert.deepEqual(matchWakePhrase("Nolan Nolan."), { status: "awake" });
  });

  it("rewrites a configured alias to the main wake word", () => {
    assert.deepEqual(matchWakePhrase("Nolen, add milk to the errands.", { aliases: ["nolen"] }), {
      status: "command",
      transcript: "add milk to the errands",
      heardTranscript: "Nolan add milk to the errands",
    });
    assert.deepEqual(matchWakePhrase("Nolen, add milk to the errands."), { status: "idle" });
  });

  it("keeps times, quote numbers, apostrophes and casing", () => {
    const match = matchWakePhrase("Nolan, remind me to call Dave at 3:30 pm about Q-1042's fence.");
    assert.equal(match.status, "command");
    if (match.status === "command") {
      assert.equal(match.transcript, "remind me to call Dave at 3:30 pm about Q-1042's fence");
    }
  });

  it("strips recogniser annotations", () => {
    assert.equal(tidyRecognisedText("(wind blowing) Nolan, [Music] stop. *laughs*"), "Nolan stop");
  });
});

describe("voice satellite — spoken replies", () => {
  it("speaks a saved task with the undo hint", () => {
    assert.equal(
      spokenReplyFor({
        decision: "saved",
        command: { proposes: { tool: "tasks", operation: "create" } },
        capture: { title: "Order bar oil" },
        undoExpiresAt: 123,
      }),
      "Done. Order bar oil is on your list. Say Nolan undo to reverse it.",
    );
  });

  it("reads back a staged write and asks for confirm or cancel", () => {
    assert.equal(
      spokenReplyFor({
        decision: "awaiting-confirmation",
        command: { proposes: { tool: "tasks", operation: "complete" } },
        capture: { title: "Order bar oil" },
      }),
      "Mark Order bar oil done? Say Nolan confirm, or Nolan cancel.",
    );
  });

  it("reads a reminder's due time in its own time zone", () => {
    const line = spokenReplyFor({
      decision: "awaiting-confirmation",
      command: { proposes: { tool: "reminders", operation: "create" } },
      // 2026-12-14 07:00 in Melbourne (UTC+11).
      capture: {
        title: "Call Dave",
        dueAt: Date.UTC(2026, 11, 13, 20, 0),
        dueTimezone: "Australia/Melbourne",
      },
    });
    assert.match(line, /^Add reminder Call Dave Monday at 7:00\s?am\? Say Nolan confirm/i);
  });

  it("speaks answers, conversation replies and their failures", () => {
    assert.equal(
      spokenReplyFor({ decision: "answered", answer: "No unpaid invoices." }),
      "No unpaid invoices.",
    );
    assert.equal(spokenReplyFor({ decision: "conversation", reply: "G'day." }), "G'day.");
    assert.equal(
      spokenReplyFor({ decision: "conversation-unavailable", conversationReason: "timeout" }),
      "Sorry, that took too long. Try again?",
    );
    assert.equal(spokenReplyFor({ decision: "unrecognized" }), "Sorry, I didn't catch that.");
  });

  it("passes on a refusal reason instead of claiming success", () => {
    assert.equal(
      spokenReplyFor({ decision: "proposed", reason: "The voice project is not commissioned." }),
      "The voice project is not commissioned.",
    );
    assert.equal(
      spokenReplyFor({ decision: "actuation-unavailable" }),
      "I can't reach that device right now, so I didn't do anything.",
    );
  });

  it("never returns an empty line", () => {
    for (const dispatch of [null, undefined, {}, { decision: "saved" }, { decision: "weird" }]) {
      assert.ok(spokenReplyFor(dispatch).length > 0);
    }
  });
});

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  redirect?: string;
};

function response(status: number, body: unknown, audio?: Buffer) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    arrayBuffer: async () => {
      const bytes = audio ?? Buffer.alloc(0);
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
    },
  };
}

function scriptedFetch(replies: ReturnType<typeof response>[], calls: Call[]): SatelliteFetch {
  return async (url, init) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      redirect: init.redirect,
      ...(init.body ? { body: init.body } : {}),
    });
    const next = replies.shift();
    if (!next) throw new Error("unexpected request");
    return next;
  };
}

describe("voice satellite — Jarvis voice client", () => {
  it("opens a client session and sends a final turn with the heard phrase", async () => {
    const calls: Call[] = [];
    const client = new JarvisVoiceClient({
      baseUrl: "http://127.0.0.1:3000/",
      fetch: scriptedFetch(
        [
          response(201, { sessionId: "s-1", profile: "client", expiresAt: 1 }),
          response(200, { dispatch: { decision: "answered", answer: "None." }, pending: null }),
        ],
        calls,
      ),
    });
    const result = await client.send({
      transcript: "any unpaid invoices",
      heardTranscript: "Nolan any unpaid invoices",
    });
    assert.deepEqual(result.dispatch, { decision: "answered", answer: "None." });
    assert.equal(calls[0]!.url, "http://127.0.0.1:3000/api/v1/voice/sessions");
    assert.deepEqual(JSON.parse(calls[0]!.body!), { profile: "client" });
    assert.equal(calls[1]!.url, "http://127.0.0.1:3000/api/v1/voice/sessions/s-1/utterances");
    assert.deepEqual(JSON.parse(calls[1]!.body!), {
      transcript: "any unpaid invoices",
      isFinal: true,
      heardTranscript: "Nolan any unpaid invoices",
    });
    assert.equal(calls[1]!.headers.authorization, undefined);
    // A redirect could carry the transcript and token to another host.
    for (const call of calls) assert.equal(call.redirect, "error");
    assert.equal(client.sessionId, "s-1");
  });

  it("reuses the session, and reopens it once when it has expired", async () => {
    const calls: Call[] = [];
    const client = new JarvisVoiceClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: scriptedFetch(
        [
          response(201, { sessionId: "s-1" }),
          response(200, { dispatch: { decision: "cancelled" } }),
          response(404, { type: "urn:jarvis:problem:voice-session-not-found" }),
          response(201, { sessionId: "s-2" }),
          response(200, { dispatch: { decision: "cancelled" } }),
        ],
        calls,
      ),
    });
    await client.send({ transcript: "cancel", heardTranscript: "Nolan cancel" });
    await client.send({ transcript: "cancel", heardTranscript: "Nolan cancel" });
    assert.equal(calls.length, 5);
    assert.match(calls[2]!.url, /sessions\/s-1\/utterances$/);
    assert.match(calls[4]!.url, /sessions\/s-2\/utterances$/);
  });

  it("never replays a turn on a 404 that isn't Jarvis saying the session is gone", async () => {
    const calls: Call[] = [];
    const client = new JarvisVoiceClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: scriptedFetch(
        [response(201, { sessionId: "s-1" }), response(404, { type: "about:blank" })],
        calls,
      ),
    });
    await assert.rejects(
      client.send({ transcript: "yes", heardTranscript: "Nolan yes" }),
      JarvisVoiceError,
    );
    assert.equal(calls.length, 2);
  });

  it("sends the service token when one is configured", async () => {
    const calls: Call[] = [];
    const client = new JarvisVoiceClient({
      baseUrl: "https://jarvis.example.ts.net",
      token: "secret-token",
      fetch: scriptedFetch(
        [response(201, { sessionId: "s" }), response(200, { dispatch: null })],
        calls,
      ),
    });
    await client.send({ transcript: "x", heardTranscript: "Nolan x" });
    for (const call of calls) assert.equal(call.headers.authorization, "Bearer secret-token");
  });

  it("raises a typed error when Jarvis refuses or cannot be reached", async () => {
    const refusing = new JarvisVoiceClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: scriptedFetch([response(201, { sessionId: "s" }), response(422, {})], []),
    });
    await assert.rejects(
      refusing.send({ transcript: "x", heardTranscript: "Nolan x" }),
      (error: unknown) => {
        assert.ok(error instanceof JarvisVoiceError);
        assert.equal(error.status, 422);
        return true;
      },
    );
    const down = new JarvisVoiceClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await assert.rejects(
      down.send({ transcript: "x", heardTranscript: "Nolan x" }),
      JarvisVoiceError,
    );
  });

  it("fetches NOLAN's voice as MP3, or null when none is configured", async () => {
    const mp3 = Buffer.from([0xff, 0xfb, 1, 2]);
    const calls: Call[] = [];
    const client = new JarvisVoiceClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: scriptedFetch([response(200, null, mp3), response(503, {})], calls),
    });
    assert.deepEqual(await client.speech("Done."), mp3);
    assert.equal(calls[0]!.url, "http://127.0.0.1:3000/api/v1/hud/speech");
    assert.equal(calls[0]!.headers.accept, "audio/mpeg");
    assert.deepEqual(JSON.parse(calls[0]!.body!), { text: "Done." });
    assert.equal(await client.speech("Done."), null);
  });

  it("refuses a URL that is not http or https", () => {
    assert.throws(() => new JarvisVoiceClient({ baseUrl: "file:///etc/passwd" }));
    assert.throws(() => new JarvisVoiceClient({ baseUrl: "not a url" }));
  });
});

describe("voice satellite — whisper.cpp transcriber", () => {
  it("posts the clip as a WAV file with the wake-word prompt", async () => {
    let seen: FormData | undefined;
    let seenUrl = "";
    let seenRedirect = "";
    const fetch: TranscriberFetch = async (url, init) => {
      seenUrl = url;
      seenRedirect = init.redirect;
      seen = init.body;
      return { ok: true, status: 200, json: async () => ({ text: " Nolan, add a task.\n" }) };
    };
    const transcriber = new WhisperServerTranscriber({
      url: "http://127.0.0.1:8178/inference",
      fetch,
    });
    const text = await transcriber.transcribe(encodeWav(tone(100, 0.2)));
    assert.equal(text, "Nolan, add a task.");
    assert.equal(seenUrl, "http://127.0.0.1:8178/inference");
    // Raw microphone audio must never follow a redirect off this machine.
    assert.equal(seenRedirect, "error");
    const file = seen!.get("file");
    assert.ok(file instanceof Blob);
    assert.equal(file.type, "audio/wav");
    assert.equal(seen!.get("response_format"), "json");
    assert.equal(seen!.get("prompt"), "Nolan.");
  });

  it("maps a refusal or an unreachable server to a transcriber error", async () => {
    const refusing = new WhisperServerTranscriber({
      url: "http://127.0.0.1:8178/inference",
      fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    });
    await assert.rejects(refusing.transcribe(Buffer.alloc(0)), TranscriberError);
    const down = new WhisperServerTranscriber({
      url: "http://127.0.0.1:8178/inference",
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await assert.rejects(down.transcribe(Buffer.alloc(0)), TranscriberError);
  });

  it("treats a reply with no text as nothing heard", async () => {
    const transcriber = new WhisperServerTranscriber({
      url: "http://127.0.0.1:8178/inference",
      fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    });
    assert.equal(await transcriber.transcribe(Buffer.alloc(0)), "");
  });
});

/** A segmenter that turns every pushed chunk into one phrase, so tests drive turns directly. */
class EchoSegmenter {
  resets = 0;
  push(chunk: Buffer): Buffer[] {
    return chunk.length > 0 ? [chunk] : [];
  }
  reset(): void {
    this.resets += 1;
  }
}

function satelliteHarness(options: {
  heard: string[];
  send?: (turn: {
    transcript: string;
    heardTranscript: string;
  }) => Promise<{ dispatch: Record<string, unknown> | null }>;
  wakeOnlyReply?: string;
}) {
  const sent: { transcript: string; heardTranscript: string }[] = [];
  const said: string[] = [];
  const events: SatelliteEvent[] = [];
  let clock = 0;
  const heard = [...options.heard];
  const segmenter = new EchoSegmenter();
  const satellite = new VoiceSatellite({
    segmenter,
    transcriber: {
      transcribe: async () => {
        const next = heard.shift();
        if (next === undefined) throw new Error("no more speech");
        return next;
      },
    },
    link: {
      send: async (turn) => {
        sent.push(turn);
        return options.send
          ? options.send(turn)
          : { dispatch: { decision: "answered", answer: "No unpaid invoices." } };
      },
    },
    speaker: {
      say: async (text) => {
        said.push(text);
        clock += 1000;
      },
    },
    ...(options.wakeOnlyReply === undefined ? {} : { wakeOnlyReply: options.wakeOnlyReply }),
    echoTailMs: 400,
    onEvent: (event) => events.push(event),
    now: () => clock,
  });
  return {
    satellite,
    segmenter,
    sent,
    said,
    events,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("voice satellite — listening loop", () => {
  it("sends a wake-word command to Jarvis and speaks the reply", async () => {
    const h = satelliteHarness({ heard: ["Nolan, any unpaid invoices?"] });
    h.satellite.acceptAudio(Buffer.from([1, 2]));
    await h.satellite.idle();
    assert.deepEqual(h.sent, [
      { transcript: "any unpaid invoices", heardTranscript: "Nolan any unpaid invoices" },
    ]);
    assert.deepEqual(h.said, ["No unpaid invoices."]);
    assert.ok(h.events.some((event) => event.type === "reply" && event.decision === "answered"));
  });

  it("drops room talk without sending it anywhere or logging the words", async () => {
    const h = satelliteHarness({ heard: ["Grab the chainsaw from the ute, mate."] });
    h.satellite.acceptAudio(Buffer.from([1, 2]));
    await h.satellite.idle();
    assert.deepEqual(h.sent, []);
    assert.deepEqual(h.said, []);
    assert.deepEqual(h.events, [{ type: "phrase-dropped", reason: "no-wake-word" }]);
    assert.ok(!JSON.stringify(h.events).includes("chainsaw"));
  });

  it("stays silent on the bare wake word unless a reply is configured", async () => {
    const quiet = satelliteHarness({ heard: ["Nolan."] });
    quiet.satellite.acceptAudio(Buffer.from([1]));
    await quiet.satellite.idle();
    assert.deepEqual(quiet.sent, []);
    assert.deepEqual(quiet.said, []);
    const chatty = satelliteHarness({ heard: ["Nolan."], wakeOnlyReply: "Yeah?" });
    chatty.satellite.acceptAudio(Buffer.from([1]));
    await chatty.satellite.idle();
    assert.deepEqual(chatty.sent, []);
    assert.deepEqual(chatty.said, ["Yeah?"]);
  });

  it("ignores the microphone while NOLAN is replying and just after", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = satelliteHarness({
      heard: ["Nolan, any unpaid invoices?", "Nolan, give me the rundown."],
      send: async () => {
        await gate;
        return { dispatch: { decision: "answered", answer: "None." } };
      },
    });
    h.satellite.acceptAudio(Buffer.from([1]));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.satellite.busy, true);
    const resetsBefore = h.segmenter.resets;
    h.satellite.acceptAudio(Buffer.from([2])); // NOLAN's own voice, or someone talking over it
    assert.ok(h.segmenter.resets > resetsBefore);
    release();
    await h.satellite.idle();
    assert.equal(h.sent.length, 1);
    // Inside the echo tail: still ignored.
    h.advance(100);
    h.satellite.acceptAudio(Buffer.from([3]));
    await h.satellite.idle();
    assert.equal(h.sent.length, 1);
    // After it: listening again.
    h.advance(500);
    h.satellite.acceptAudio(Buffer.from([4]));
    await h.satellite.idle();
    assert.equal(h.sent.length, 2);
  });

  it("says Jarvis is unreachable rather than staying silent", async () => {
    const h = satelliteHarness({
      heard: ["Nolan, add a task, buy bar oil."],
      send: async () => {
        throw new JarvisVoiceError("Jarvis could not be reached.", 0);
      },
    });
    h.satellite.acceptAudio(Buffer.from([1]));
    await h.satellite.idle();
    assert.deepEqual(h.said, [UNREACHABLE_REPLY]);
    assert.ok(h.events.some((event) => event.type === "jarvis-failed"));
  });

  it("keeps listening after the transcriber fails", async () => {
    const h = satelliteHarness({ heard: [] });
    h.satellite.acceptAudio(Buffer.from([1]));
    await h.satellite.idle();
    assert.ok(h.events.some((event) => event.type === "transcriber-failed"));
    assert.equal(h.satellite.busy, false);
  });

  it("drops phrases beyond the backlog instead of queueing without limit", async () => {
    const h = satelliteHarness({ heard: ["a", "b", "c", "d", "e"] });
    for (let i = 0; i < 5; i += 1) h.satellite.acceptAudio(Buffer.from([i + 1]));
    await h.satellite.idle();
    const dropped = h.events.filter(
      (event) => event.type === "phrase-dropped" && event.reason === "backlog",
    );
    assert.equal(dropped.length, 3);
  });
});

describe("voice satellite — settings", () => {
  it("defaults to the loopback Jarvis server and requires a whisper URL", () => {
    assert.throws(() => readSatelliteConfig({}), /JARVIS_SATELLITE_WHISPER_URL is required/);
    const config = readSatelliteConfig({
      JARVIS_HTTP_PORT: "3100",
      JARVIS_SATELLITE_WHISPER_URL: "http://127.0.0.1:8178/inference",
    });
    assert.equal(config.jarvisUrl, "http://127.0.0.1:3100");
    assert.equal(config.token, undefined);
    assert.deepEqual(config.captureCommand, defaultCaptureCommand());
    assert.equal(config.useNolanVoice, true);
    assert.equal(config.silenceMs, 900);
  });

  it("requires a token for a Jarvis server on another machine", () => {
    const env = {
      JARVIS_SATELLITE_WHISPER_URL: "http://127.0.0.1:8178/inference",
      JARVIS_SATELLITE_JARVIS_URL: "https://jarvis.example.ts.net",
    };
    assert.throws(() => readSatelliteConfig(env), /JARVIS_SATELLITE_TOKEN is required/);
    assert.equal(readSatelliteConfig({ ...env, JARVIS_SATELLITE_TOKEN: "t" }).token, "t");
  });

  it("refuses plain http to a Jarvis server on another machine", () => {
    assert.throws(
      () =>
        readSatelliteConfig({
          JARVIS_SATELLITE_WHISPER_URL: "http://127.0.0.1:8178/inference",
          JARVIS_SATELLITE_JARVIS_URL: "http://192.168.1.20:3000",
          JARVIS_SATELLITE_TOKEN: "t",
        }),
      /must be https/,
    );
    assert.throws(
      () => new JarvisVoiceClient({ baseUrl: "http://192.168.1.20:3000", token: "t" }),
      /must be https/,
    );
    // Transcripts are private even with no token.
    assert.throws(
      () => new JarvisVoiceClient({ baseUrl: "http://192.168.1.20:3000" }),
      /must be https/,
    );
    assert.doesNotThrow(
      () => new JarvisVoiceClient({ baseUrl: "http://127.0.0.1:3000", token: "t" }),
    );
  });

  it("keeps microphone audio on this machine", () => {
    for (const url of [
      "http://192.168.1.30:8178/inference",
      "https://whisper.example.com/inference",
    ])
      assert.throws(
        () => readSatelliteConfig({ JARVIS_SATELLITE_WHISPER_URL: url }),
        /must be on this machine/,
        url,
      );
    for (const url of ["http://localhost:8178/inference", "http://[::1]:8178/inference"])
      assert.doesNotThrow(() => readSatelliteConfig({ JARVIS_SATELLITE_WHISPER_URL: url }), url);
  });

  it("parses the microphone, commands, aliases and tuning strictly", () => {
    const config = readSatelliteConfig({
      JARVIS_SATELLITE_WHISPER_URL: "http://127.0.0.1:8178/inference",
      JARVIS_SATELLITE_MIC_DEVICE: "plughw:CARD=Speak2,DEV=0",
      JARVIS_SATELLITE_PLAYER_COMMAND: '["ffplay","-nodisp","-autoexit","-"]',
      JARVIS_SATELLITE_WAKE_ALIASES: "Nolen, noland",
      JARVIS_SATELLITE_NOLAN_VOICE: "false",
      JARVIS_SATELLITE_SILENCE_MS: "1200",
    });
    assert.deepEqual(config.captureCommand.slice(-2), ["-D", "plughw:CARD=Speak2,DEV=0"]);
    assert.deepEqual(config.playerCommand, ["ffplay", "-nodisp", "-autoexit", "-"]);
    assert.deepEqual(config.wakeAliases, ["nolen", "noland"]);
    assert.equal(config.useNolanVoice, false);
    assert.equal(config.silenceMs, 1200);
    const base = { JARVIS_SATELLITE_WHISPER_URL: "http://127.0.0.1:8178/inference" };
    assert.throws(() =>
      readSatelliteConfig({ ...base, JARVIS_SATELLITE_PLAYER_COMMAND: "mpg123 -q -" }),
    );
    assert.throws(() => readSatelliteConfig({ ...base, JARVIS_SATELLITE_WAKE_ALIASES: "no lan" }));
    assert.throws(() => readSatelliteConfig({ ...base, JARVIS_SATELLITE_SILENCE_MS: "50" }));
    assert.throws(() => readSatelliteConfig({ ...base, JARVIS_SATELLITE_NOLAN_VOICE: "maybe" }));
    assert.throws(() => readSatelliteConfig({ JARVIS_SATELLITE_WHISPER_URL: "ftp://x/inference" }));
  });

  it("recognises loopback hosts", () => {
    for (const host of ["127.0.0.1", "127.1.2.3", "localhost", "[::1]", "::1"])
      assert.equal(isLoopbackHost(host), true, host);
    for (const host of [
      "192.168.1.20",
      "jarvis.local",
      "127.0.0.1.example.com",
      "127.999.999.999",
      "127.0.0",
      "127.0.0.01x",
    ])
      assert.equal(isLoopbackHost(host), false, host);
  });
});

describe("voice satellite — system audio", () => {
  it("plays NOLAN's MP3 when Jarvis has a voice", async () => {
    const runs: { argv: readonly string[]; stdin?: Buffer }[] = [];
    const speaker = new CommandSpeaker({
      fetchAudio: async () => Buffer.from([1, 2, 3]),
      run: async (argv, stdin) => {
        runs.push({ argv, ...(stdin ? { stdin } : {}) });
        return 0;
      },
    });
    await speaker.say("Done.");
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0]!.argv, ["mpg123", "-q", "-"]);
    assert.deepEqual(runs[0]!.stdin, Buffer.from([1, 2, 3]));
  });

  it("falls back to the local voice, passing the text as one argument", async () => {
    const runs: (readonly string[])[] = [];
    const speaker = new CommandSpeaker({
      fetchAudio: async () => null,
      run: async (argv) => {
        runs.push(argv);
        return 0;
      },
    });
    await speaker.say("Done; rm -rf ~");
    assert.deepEqual(runs, [["espeak-ng", "Done; rm -rf ~"]]);
  });

  it("falls back when the player is missing, and reports a failed local voice", async () => {
    const runs: (readonly string[])[] = [];
    const speaker = new CommandSpeaker({
      fetchAudio: async () => Buffer.from([1]),
      run: async (argv) => {
        runs.push(argv);
        if (argv[0] === "mpg123") throw new Error("spawn mpg123 ENOENT");
        return 1;
      },
    });
    await assert.rejects(speaker.say("Done."), /exited with code 1/);
    assert.deepEqual(runs, [
      ["mpg123", "-q", "-"],
      ["espeak-ng", "Done."],
    ]);
  });

  it("streams capture audio and restarts the capture command when it stops", async () => {
    const children: (EventEmitter & { stdout: PassThrough; killed: boolean; kill(): void })[] = [];
    const spawned: string[][] = [];
    const source = new CommandAudioSource({
      command: defaultCaptureCommand("hw:1"),
      restartDelayMs: 5,
      spawn: (command, args) => {
        spawned.push([command, ...args]);
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          killed: false,
          kill() {
            this.killed = true;
          },
        });
        children.push(child);
        return child as unknown as CaptureProcess;
      },
    });
    const chunks: Buffer[] = [];
    source.start((chunk) => chunks.push(chunk));
    children[0]!.stdout.write(Buffer.from([1, 2]));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(Buffer.concat(chunks), Buffer.from([1, 2]));
    children[0]!.emit("close", 1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(spawned.length, 2);
    assert.deepEqual(spawned[0]!.slice(0, 2), ["arecord", "-q"]);
    assert.deepEqual(spawned[0]!.slice(-2), ["-D", "hw:1"]);
    source.stop();
    assert.equal(children[1]!.killed, true);
    children[1]!.emit("close", null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(spawned.length, 2);
  });
});
