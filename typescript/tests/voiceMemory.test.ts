import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { InMemoryPreferenceStore } from "../src/preferences/inMemoryPreferenceStore.js";
import {
  createAnthropicVoiceReasoner,
  type AnthropicVoiceMessages,
} from "../src/voice/voiceAnthropicReasoner.js";
import { VoiceConversationService } from "../src/voice/voiceConversation.js";
import { AbsentHardwareProvider } from "../src/voice/voiceHardware.js";
import {
  MAX_VOICE_MEMORIES,
  VOICE_MEMORY_CATEGORY,
  VoiceMemory,
} from "../src/voice/voiceMemory.js";
import { VoiceSession } from "../src/voice/voiceSession.js";

const live = () => true;

describe("VoiceMemory", () => {
  it("saves, replaces by topic, recalls in a later turn and forgets", async () => {
    const store = new InMemoryPreferenceStore();
    const first = await new VoiceMemory(store).turn(live);
    assert.deepEqual(first.items, []);
    assert.equal((await first.remember("Chainsaw", "Benny runs a Stihl.")).ok, true);
    const replaced = await first.remember(" chainsaw ", "Benny runs a Husqvarna.");
    assert.match(replaced.message, /replacing: Benny runs a Stihl/);
    const [entry] = await store.list();
    assert.equal(entry!.category, VOICE_MEMORY_CATEGORY);

    const memory = new VoiceMemory(store);
    const later = await memory.turn(live);
    assert.deepEqual(
      later.items?.map(({ topic, fact }) => ({ topic, fact })),
      [{ topic: "Chainsaw", fact: "Benny runs a Husqvarna." }],
    );
    assert.equal((await later.forget("CHAINSAW")).ok, true);
    assert.deepEqual((await memory.turn(live)).items, []);
    assert.equal((await later.forget("Chainsaw")).ok, false);
  });

  it("reads other saved preferences but never replaces or forgets them", async () => {
    const store = new InMemoryPreferenceStore();
    await store.add({ key: "Trim colour", value: "Black", category: "paint" });
    const turn = await new VoiceMemory(store).turn(live);
    assert.equal(turn.items?.[0]?.fact, "Black");
    assert.equal((await turn.forget("Trim colour")).ok, false);
    await turn.remember("Trim colour", "White");
    assert.deepEqual((await store.list()).map((entry) => entry.value).sort(), ["Black", "White"]);
  });

  it("refuses secrets, long facts, a full memory and a finished conversation", async () => {
    const store = new InMemoryPreferenceStore();
    const turn = await new VoiceMemory(store).turn(live);
    for (const fact of [
      "My card is 4111 1111 1111 1111",
      "The wifi password is hunter2",
      "Key sk_live_abcdef1234567890abcdef",
      "x".repeat(301),
      "  ",
    ])
      assert.equal((await turn.remember("Thing", fact)).ok, false, fact);
    const ended = await new VoiceMemory(store).turn(() => false);
    assert.equal((await ended.remember("Dog", "His dog is Rex.")).ok, false);
    assert.deepEqual(await store.list(), []);
    // A phone number is an ordinary thing to remember.
    assert.equal((await turn.remember("Mum's number", "Mum is on 0400 000 000.")).ok, true);
    for (let i = 1; i < MAX_VOICE_MEMORIES; i += 1)
      await store.add({ key: `T${i}`, value: "v", category: VOICE_MEMORY_CATEGORY });
    assert.match((await turn.remember("One more", "Fact.")).message, /full/);
  });

  it("carries on without memory when the store fails or hangs, and changes nothing", async () => {
    const broken = new InMemoryPreferenceStore();
    broken.list = () => Promise.reject(new Error("down"));
    const hung = new InMemoryPreferenceStore();
    hung.list = () => new Promise(() => {});
    for (const store of [broken, hung]) {
      const turn = await new VoiceMemory(store, Date.now, 10).turn(live);
      assert.equal(turn.items, null);
      assert.equal((await turn.remember("Dog", "Rex.")).ok, false);
    }
  });
});

describe("NOLAN using memory", () => {
  type Params = {
    system: { text: string; cache_control?: unknown }[];
    tools: { name: string }[];
    messages: { role: string; content: unknown }[];
  };
  const use = (name: string, input: object, id = name) => ({ type: "tool_use", id, name, input });
  const text = (value: string) => ({ type: "text", text: value });
  const tools = (...content: object[]) => ({ stop_reason: "tool_use", content });
  const end = (value: string) => ({ stop_reason: "end_turn", content: [text(value)] });
  const REMEMBER = use("remember", { topic: "Dog", fact: "Benny's dog is Rex." });

  function nolan(store: InMemoryPreferenceStore, responses: object[]) {
    const calls: Params[] = [];
    const client = {
      parse: async (params: unknown) => {
        calls.push(structuredClone(params) as Params);
        return responses.shift();
      },
    } as unknown as AnthropicVoiceMessages;
    const service = new VoiceConversationService({
      reasoner: createAnthropicVoiceReasoner(
        { apiKey: "test-only", model: "claude-opus-5-5", timeoutMs: 1_000 },
        { client },
      ),
      memory: new VoiceMemory(store),
    });
    const session = () =>
      new VoiceSession({
        profile: "client",
        provider: new AbsentHardwareProvider(),
        dictation: { enabled: true, now: () => Date.now(), timezone: "Australia/Melbourne" },
        queries: { answer: async () => ({ status: "answered", answer: "None." }) },
      } as ConstructorParameters<typeof VoiceSession>[0]);
    const say = (transcript: string, chat = session()) =>
      service.respond({ session: chat, transcript });
    return { calls, session, say };
  }

  it("remembers in one conversation and knows it in the next", async () => {
    const store = new InMemoryPreferenceStore();
    const { calls, say } = nolan(store, [
      tools(text("Good name."), REMEMBER),
      end("I'll remember that."),
      end("Rex."),
    ]);
    assert.deepEqual(await say("my dog's name is Rex"), {
      status: "answered",
      reply: "Good name. I'll remember that.",
    });
    assert.equal((await store.list())[0]!.value, "Benny's dog is Rex.");
    await say("what's my dog called?");
    const system = calls[2]!.system;
    assert.match(system[1]!.text, /- Dog: Benny's dog is Rex\. \(saved /);
    assert.ok(system[1]!.cache_control);
    assert.equal(calls[2]!.messages.length, 1, "a new session has no history of its own");
    assert.ok(["remember", "forget"].every((name) => calls[2]!.tools.some((t) => t.name === name)));
  });

  it("tells a later turn of the same conversation what it already changed", async () => {
    const store = new InMemoryPreferenceStore();
    const { calls, session, say } = nolan(store, [
      tools(REMEMBER),
      end("Noted."),
      tools(use("forget", { topic: "Dog" })),
      end("Forgotten."),
      tools(use("voice_query", { commandId: "client.unpaid-invoices" })),
      end("Nothing owing."),
      end("Sure."),
      end("Sure."),
    ]);
    const chat = session();
    await say("my dog is Rex", chat);
    await say("forget the dog", chat);
    await say("what's owing?", chat);
    await say("did you check?", chat);
    assert.match(
      calls[6]!.system.at(-1)!.text,
      /remembered "Dog: Benny's dog is Rex\." \(Saved\.\); forgot "Dog" \(Forgotten: Benny's dog is Rex\.\); checked client\.unpaid-invoices\./,
    );
    await say("hello");
    assert.doesNotMatch(calls[7]!.system.at(-1)!.text, /really did earlier/);
  });

  it("never saves anything after reading a web page or a record in the same turn", async () => {
    const store = new InMemoryPreferenceStore();
    const lookup = use("voice_query", { commandId: "client.unpaid-invoices" });
    const search = { type: "server_tool_use", id: "s", name: "web_search", input: {} };
    const afterRecord = nolan(store, [tools(lookup), tools(REMEMBER), end("Done.")]);
    await afterRecord.say("what's owing?");
    const afterSearch = nolan(store, [tools(search, REMEMBER), end("Done.")]);
    await afterSearch.say("look it up");
    assert.deepEqual(await store.list(), []);
    assert.match(JSON.stringify(afterSearch.calls[1]!.messages), /"is_error":true/);

    // Asked for together, nothing has been read yet, so the memory is saved.
    const together = nolan(store, [tools(REMEMBER, lookup), end("Nothing owing.")]);
    await together.say("my dog is Rex, and what's owing?");
    assert.equal((await store.list()).length, 1);
  });

  it("treats a malformed memory request as a failed tool, not a failed answer", async () => {
    const store = new InMemoryPreferenceStore();
    const { say } = nolan(store, [tools(use("remember", { topic: "Dog" })), end("Sorry, no.")]);
    assert.equal((await say("remember the dog")).status, "answered");
    assert.deepEqual(await store.list(), []);
  });
});
