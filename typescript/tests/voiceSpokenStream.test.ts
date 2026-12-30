import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  createAnthropicVoiceReasoner,
  type AnthropicVoiceMessages,
} from "../src/voice/voiceAnthropicReasoner.js";
import {
  ReplySpeaker,
  SEARCHING_LINE,
  type ConversationReasonerInput,
} from "../src/voice/voiceConversation.js";
import { VOICE_COMMANDS } from "../src/voice/voiceCommands.js";

const FIRST = "Gum trees drop limbs to save water. ";
const SECOND = "It happens most on hot, still afternoons.";

describe("ReplySpeaker", () => {
  const speaker = (max = 900) => {
    const said: string[] = [];
    return { said, speak: new ReplySpeaker((text) => said.push(text), max) };
  };

  it("releases a sentence only once the model has carried on past it", () => {
    const { said, speak } = speaker();
    speak.text("Gum trees drop limbs");
    speak.text(FIRST);
    assert.deepEqual(said, []);
    speak.text(`${FIRST}It`);
    assert.deepEqual(said, [FIRST.trim()]);
    speak.finish(FIRST + SECOND);
    assert.deepEqual(said, [FIRST.trim(), SECOND]);
  });

  it("stays silent for a reply that never got a piece out, so the page speaks it whole", () => {
    const { said, speak } = speaker();
    speak.text("G'day.");
    speak.finish("G'day.");
    assert.deepEqual(said, []);
  });

  it("says it is looking something up once, then the whole answer", () => {
    const { said, speak } = speaker();
    speak.search();
    speak.search();
    speak.text("Tops of 31.");
    speak.finish("Tops of 31.");
    assert.deepEqual(said, [SEARCHING_LINE, "Tops of 31."]);
  });

  it("never speaks past the reply limit", () => {
    const { said, speak } = speaker(40);
    const long = `${FIRST}${"More words here to say. ".repeat(20)}End`;
    speak.text(`${FIRST}It`);
    speak.text(long);
    speak.finish(FIRST.trim());
    assert.deepEqual(said, [FIRST.trim()]);
  });
});

describe("Anthropic reasoner streaming", () => {
  const input = (overrides: Partial<ConversationReasonerInput>): ConversationReasonerInput => ({
    transcript: "Why?",
    profile: "client",
    catalog: VOICE_COMMANDS.filter((command) => command.profile === "client"),
    history: [],
    query: async () => ({ status: "answered", answer: "None." }),
    rejectMalformedRequest: () => {},
    reserveNextCall: () => true,
    ...overrides,
  });
  const start = (type: string) => ({ type: "content_block_start", content_block: { type } });
  const delta = (text: string) => ({
    type: "content_block_delta",
    delta: { type: "text_delta", text },
  });
  const reasoner = (client: AnthropicVoiceMessages, timeoutMs = 20_000) =>
    createAnthropicVoiceReasoner(
      { apiKey: "test-only", model: "claude-opus-5-5", timeoutMs },
      { client },
    );
  const parse: AnthropicVoiceMessages["parse"] = async () => {
    throw new Error("parse must not be used while streaming");
  };

  it("reports the growing reply, a web search, and starts the text again after the tool", async () => {
    const texts: string[] = [];
    let searches = 0;
    const events = [
      start("text"),
      delta("Checking. "),
      start("server_tool_use"),
      start("web_search_tool_result"),
      start("text"),
      delta("Tops "),
      delta("of 31."),
    ];
    const stream = (() => ({
      async *[Symbol.asyncIterator]() {
        yield* events;
      },
      finalMessage: async () => ({
        stop_reason: "end_turn",
        content: [
          { type: "text", text: "Checking. " },
          { type: "server_tool_use", id: "s", name: "web_search", input: {} },
          { type: "web_search_tool_result", tool_use_id: "s", content: [] },
          { type: "text", text: "Tops of 31." },
        ],
      }),
    })) as unknown as NonNullable<AnthropicVoiceMessages["stream"]>;
    const result = await reasoner({ parse, stream }).reply(
      input({ onText: (text) => texts.push(text), onSearch: () => (searches += 1) }),
    );
    assert.deepEqual(result, { status: "answered", reply: "Tops of 31." });
    assert.deepEqual(texts, ["Checking. ", "Tops ", "Tops of 31."]);
    assert.equal(searches, 1);
  });

  it("gives up on a stream that stalls after connecting", async () => {
    const stream = ((_params: unknown, options: { signal: AbortSignal }) => ({
      // eslint-disable-next-line require-yield
      async *[Symbol.asyncIterator]() {
        await new Promise((_resolve, reject) => {
          const keepAlive = setTimeout(() => {}, 5_000);
          options.signal.addEventListener("abort", () => {
            clearTimeout(keepAlive);
            reject(new Error("aborted"));
          });
        });
      },
      finalMessage: async () => ({ stop_reason: "end_turn", content: [] }),
    })) as unknown as NonNullable<AnthropicVoiceMessages["stream"]>;
    assert.deepEqual(await reasoner({ parse, stream }, 20).reply(input({ onText: () => {} })), {
      status: "unavailable",
      reason: "timeout",
    });
  });
});

describe("HUD spoken reply", () => {
  const source = readFileSync(
    new URL("../src/mcp/hud/scripts/12-spoken-reply.js", import.meta.url),
    "utf8",
  );
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

  function page(options: { failSpeech?: boolean } = {}) {
    const fetched: string[] = [];
    const played: string[] = [];
    const browser: string[] = [];
    const element = { textContent: "", setAttribute() {} };
    const player = {
      src: "",
      onended: () => {},
      onerror: () => {},
      play() {
        played.push(this.src);
        return Promise.resolve();
      },
    };
    const api = new Function(
      "fetch",
      "window",
      "nolanAudioPlayer",
      "browserSpeak",
      "document",
      "readResponse",
      `var speechGeneration = 0, speechInFlight = false, nolanVoice = "unknown", nolanVoiceRetryAt = 0;
       var nolanAudio = null, nolanPlayerUnlocked = true;
       function stopNolanAudio() {} function speechStatus() {} function noteSpeech() {} function noteSpeechEnded() {}
       ${source}
       return { startSpokenReply, readSpokenResponse, stop() { speechGeneration += 1; }, busy() { return speechInFlight; } };`,
    )(
      async (_url: string, init: { body: string }) => {
        const { text } = JSON.parse(init.body) as { text: string };
        fetched.push(text);
        return { ok: !options.failSpeech, status: 502, blob: async () => text };
      },
      { Audio: class {}, URL: { createObjectURL: (blob: string) => blob, revokeObjectURL() {} } },
      () => player,
      (text: string) => browser.push(text),
      { getElementById: () => element },
      async (response: { json(): unknown }) => response.json(),
    );
    return { api, fetched, played, browser, player, element };
  }

  it("plays pieces in order, fetching the next while the first is still playing", async () => {
    const p = page();
    const reply = p.api.startSpokenReply();
    reply.say("One.");
    reply.say("Two.");
    await tick();
    assert.deepEqual(p.fetched, ["One.", "Two."]);
    assert.deepEqual(p.played, ["One."]);
    p.player.onended();
    await tick();
    assert.deepEqual(p.played, ["One.", "Two."]);
    assert.equal(p.api.busy(), true);
    p.player.onended();
    reply.end();
    assert.equal(p.api.busy(), false);
  });

  it("stops at once and fetches nothing more after Stop", async () => {
    const p = page();
    const reply = p.api.startSpokenReply();
    reply.say("One.");
    await tick();
    p.api.stop();
    reply.say("Two.");
    p.player.onended();
    reply.end();
    await tick();
    assert.deepEqual(p.fetched, ["One."]);
    assert.deepEqual(p.played, ["One."]);
  });

  it("reads everything unsaid in the browser voice when ElevenLabs fails", async () => {
    const p = page({ failSpeech: true });
    const reply = p.api.startSpokenReply();
    reply.say("One.");
    reply.say("Two.");
    await tick();
    reply.end();
    await tick();
    assert.deepEqual(p.browser, ["One. Two."]);
  });

  const streamed = (chunks: string[]) => {
    const encoder = new TextEncoder();
    const queue = chunks.map((chunk) => encoder.encode(chunk));
    return {
      ok: true,
      headers: { get: () => "application/x-ndjson" },
      body: {
        getReader: () => ({
          read: async () => ({ done: queue.length === 0, value: queue.shift() }),
        }),
      },
    };
  };

  it("reads lines split across chunks, and speaks nothing for a turn that was stopped", async () => {
    const lines = [
      '{"say":"On',
      'e."}\n{"say":"Two."}\n{"result":{"dispatch":{"decision":"x"}',
      "}}\n",
    ];
    const p = page();
    const payload = await p.api.readSpokenResponse(streamed(lines), () => true);
    assert.equal(payload.dispatch.decision, "x");
    assert.equal(p.element.textContent, "One. Two.");
    await tick();
    assert.deepEqual(p.fetched, ["One.", "Two."]);

    const stopped = page();
    await stopped.api.readSpokenResponse(streamed(lines), () => false);
    await tick();
    assert.deepEqual(stopped.fetched, []);
  });

  it("treats a stream that ends without a result as a failure", async () => {
    await assert.rejects(page().api.readSpokenResponse(streamed(['{"say":"One."}\n']), () => true));
  });
});
