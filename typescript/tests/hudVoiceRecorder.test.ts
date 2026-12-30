import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { HUD_DIR, bundleHud } from "../src/mcp/hud/bundle.mjs";
import { recordingSeconds } from "../src/voice/elevenLabsTranscription.js";

type Segmenter = {
  speaking(): boolean;
  push(samples: Float32Array, overNolan?: boolean): void;
};
type Heard = { text: string; isFinal: boolean };
type Recorder = {
  start(): void;
  abort(): void;
  starting: boolean;
  onresult?: (event: { results: (ArrayLike<{ transcript: string }> & Heard)[] }) => void;
  onerror?: (event: { error: string }) => void;
  onend?: () => void;
  onstart?: () => void;
};
type Pieces = {
  voiceSegmenter(
    rate: number,
    on: { start(): void; drop(): void; segment(samples: Float32Array): void },
  ): Segmenter;
  voiceWav(samples: Float32Array, rate: number): ArrayBuffer;
  voiceDownsampler(from: number, to: number): (input: Float32Array) => Float32Array;
  canRecordVoice(view: unknown): boolean;
  onAppleTouch(view: unknown): boolean;
  RecordedRecognition: new (view: unknown, host: unknown) => Recorder;
};

const source = readFileSync(new URL("scripts/14-voice-recorder.js", HUD_DIR), "utf8");
const pieces = new Function(
  `${source}\nreturn { voiceSegmenter, voiceWav, voiceDownsampler, canRecordVoice, onAppleTouch, RecordedRecognition };`,
)() as Pieces;

const RATE = 16_000;
const FRAME = 640; // 40 ms
function sound(level: number, frames: number): Float32Array[] {
  return Array.from({ length: frames }, () =>
    Float32Array.from({ length: FRAME }, (_, i) => (i % 2 ? level : -level)),
  );
}
const ticks = async () => {
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function listen() {
  const seen = { starts: 0, drops: 0, segments: [] as number[] };
  const segmenter = pieces.voiceSegmenter(RATE, {
    start: () => (seen.starts += 1),
    drop: () => (seen.drops += 1),
    segment: (samples) => seen.segments.push(samples.length / RATE),
  });
  const play = (level: number, frames: number, overNolan = false) =>
    sound(level, frames).forEach((frame) => segmenter.push(frame, overNolan));
  return { seen, segmenter, play };
}

describe("finding a sentence in the phone's microphone", () => {
  it("keeps the start of the first word and ends after a pause", () => {
    const { seen, play } = listen();
    play(0.001, 50);
    play(0.1, 40);
    play(0.001, 12); // a breath, not the end
    play(0.1, 20);
    assert.equal(seen.segments.length, 0);
    play(0.001, 25);
    assert.equal(seen.starts, 1);
    assert.equal(seen.segments.length, 1);
    // 2.88 s said, 0.8 s of pause, and the lead-in before the first word.
    assert.ok(seen.segments[0]! > 3.7 && seen.segments[0]! < 4.2, String(seen.segments[0]));
  });

  it("ignores silence and a single knock", () => {
    const { seen, play } = listen();
    play(0.001, 200);
    play(0.3, 2);
    play(0.001, 40);
    assert.deepEqual(seen, { starts: 0, drops: 0, segments: [] });
  });

  it("learns steady noise instead of recording it for ever, and still hears over it", () => {
    const { seen, segmenter, play } = listen();
    play(0.03, 3000); // two minutes of a generator
    assert.equal(segmenter.speaking(), false);
    assert.ok(seen.segments.length <= 2, String(seen.segments.length));
    const before = seen.segments.length;
    play(0.2, 40);
    play(0.03, 30);
    assert.equal(seen.segments.length, before + 1);
  });

  it("cuts long speech so every piece fits the upload limit, and shorter still over NOLAN", () => {
    const long = listen();
    for (let i = 0; i < 80; i += 1) {
      long.play(0.1, 15);
      long.play(0.001, 5);
    }
    assert.ok(long.seen.segments.length >= 2);
    const biggest = pieces.voiceWav(
      new Float32Array(Math.ceil(Math.max(...long.seen.segments) * RATE)),
      RATE,
    );
    assert.ok(recordingSeconds(Buffer.from(biggest)) !== null);
    const over = listen();
    over.play(0.1, 150, true);
    assert.ok(over.seen.segments[0]! < 6);
  });
});

describe("the recording itself", () => {
  it("is a WAV the Lenovo accepts, at the right length after shrinking", () => {
    const shrink = pieces.voiceDownsampler(48_000, RATE);
    let total = 0;
    for (let i = 0; i < 48; i += 1) total += shrink(new Float32Array(1000)).length;
    assert.ok(Math.abs(total - RATE) <= 1);
    const odd = pieces.voiceDownsampler(44_100, RATE)(new Float32Array(44_100)).length;
    assert.ok(Math.abs(odd - RATE) <= 1);
    assert.equal(recordingSeconds(Buffer.from(pieces.voiceWav(new Float32Array(RATE), RATE))), 1);
  });
});

describe("which devices record", () => {
  it("picks iPhones and iPads, whichever browser they use", () => {
    const apple = (userAgent: string, maxTouchPoints = 0) =>
      pieces.onAppleTouch({ navigator: { userAgent, maxTouchPoints } });
    assert.equal(apple("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) CriOS/140"), true);
    assert.equal(apple("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5), true);
    assert.equal(apple("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), false);
    assert.equal(apple("Mozilla/5.0 (X11; Linux x86_64) Chrome/143"), false);
    assert.equal(pieces.canRecordVoice({}), false);
  });
});

function phone(
  options: {
    replies?: { status: number; text?: string }[];
    refuse?: string;
    quiet?: () => boolean;
  } = {},
) {
  const log: string[] = [];
  const heard: Heard[] = [];
  const track = { onended: null as null | (() => void), stop: () => log.push("mic off") };
  const node = {
    onaudioprocess: null as null | ((event: unknown) => void),
    connect() {},
    disconnect() {},
  };
  let hidden: (() => void) | undefined;
  const document = {
    hidden: false,
    addEventListener: (_: string, run: () => void) => (hidden = run),
    removeEventListener: () => (hidden = undefined),
  };
  const replies = [...(options.replies ?? [])];
  const view = {
    document,
    AudioContext: class {
      sampleRate = RATE;
      state = "running";
      destination = {};
      resume = async () => {};
      close = async () => {};
      createScriptProcessor = () => node;
      createMediaStreamSource = () => ({ connect() {} });
    },
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          if (options.refuse) throw Object.assign(new Error("no"), { name: options.refuse });
          return { getTracks: () => [track] };
        },
      },
    },
    fetch: async (url: string, init: { body: ArrayBuffer }) => {
      log.push(`${url} ${recordingSeconds(Buffer.from(init.body)) === null ? "bad" : "wav"}`);
      const reply = replies.shift() ?? { status: 200, text: "What's on today?" };
      return {
        ok: reply.status === 200,
        status: reply.status,
        json: async () => ({ text: reply.text }),
      };
    },
  };
  const recorder = new pieces.RecordedRecognition(view, {
    clock: () => 0,
    speaking: () => false,
    quiet: options.quiet ?? (() => false),
    nothing: () => log.push("nothing"),
    notice: () => log.push("notice"),
  });
  recorder.onresult = (event) => {
    const result = event.results[0]!;
    heard.push({ text: result[0]!.transcript, isFinal: result.isFinal });
  };
  recorder.onerror = (event) => log.push(event.error);
  recorder.onend = () => log.push("end");
  const say = (level: number, frames: number) =>
    sound(level, frames).forEach((data) =>
      node.onaudioprocess?.({ inputBuffer: { getChannelData: () => data } }),
    );
  const sentence = async () => {
    say(0.1, 20);
    say(0.001, 25);
    await ticks();
  };
  return { recorder, log, heard, say, sentence, document, hide: () => hidden?.() };
}

describe("the phone recorder in place of the browser's recogniser", () => {
  it("hands over what was said like the browser would", async () => {
    const it = phone();
    it.recorder.start();
    assert.equal(it.recorder.starting, true);
    await ticks();
    assert.equal(it.recorder.starting, false);
    await it.sentence();
    assert.deepEqual(it.log, ["/api/v1/hud/transcribe wav"]);
    assert.deepEqual(it.heard, [
      { text: "…", isFinal: false },
      { text: "What's on today?", isFinal: true },
    ]);
  });

  it("turns the microphone off after a quiet spell and when the page is hidden", async () => {
    let quiet = false;
    const idle = phone({ quiet: () => quiet });
    idle.recorder.start();
    await ticks();
    idle.say(0.001, 5);
    assert.deepEqual(idle.log, []);
    quiet = true;
    idle.say(0.001, 1);
    assert.deepEqual(idle.log, ["mic off", "idle", "end"]);

    const away = phone();
    away.recorder.start();
    await ticks();
    away.document.hidden = true;
    away.hide();
    assert.deepEqual(away.log, ["mic off", "idle", "end"]);
  });

  it("says why it stopped: refused, not set up, over the limit, or not getting through", async () => {
    const refused = phone({ refuse: "NotAllowedError" });
    refused.recorder.start();
    await ticks();
    assert.deepEqual(refused.log, ["not-allowed", "end"]);
    for (const [status, code] of [
      [503, "recorder-off"],
      [429, "recorder-limit"],
    ] as const) {
      const it = phone({ replies: [{ status }] });
      it.recorder.start();
      await ticks();
      await it.sentence();
      assert.deepEqual(it.log.slice(-3), ["mic off", code, "end"]);
    }
    const flaky = phone({ replies: [{ status: 502 }, { status: 502 }] });
    flaky.recorder.start();
    await ticks();
    await flaky.sentence();
    assert.equal(flaky.log.at(-1), "notice");
    await flaky.sentence();
    assert.deepEqual(flaky.log.slice(-3), ["mic off", "recorder-failed", "end"]);
  });

  it("sends nothing on after Stop, and passes over noise with no words in it", async () => {
    const stopped = phone();
    stopped.recorder.start();
    await ticks();
    stopped.say(0.1, 20);
    stopped.say(0.001, 25);
    stopped.recorder.abort();
    await ticks();
    assert.equal(stopped.heard.filter((item) => item.isFinal).length, 0);
    const wordless = phone({ replies: [{ status: 200, text: "" }] });
    wordless.recorder.start();
    await ticks();
    await wordless.sentence();
    assert.equal(wordless.log.at(-1), "nothing");
    assert.equal(wordless.heard.filter((item) => item.isFinal).length, 0);
  });

  it("tells the owner on the Voice page where the recording goes", () => {
    assert.match(bundleHud(), /What you say is sent to ElevenLabs to be turned into text/);
  });
});
