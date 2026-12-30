import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { HUD_DIR } from "../src/mcp/hud/bundle.mjs";

const piece = readFileSync(new URL("scripts/13-listening.js", HUD_DIR), "utf8");

/** The listening piece on its own, with a clock the test moves and a note of what gets sent. */
function listening(recorded = true) {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const sent: string[] = [];
  const stubs = {
    state: { profile: "client", recognition: { recorded, busy: () => false } },
    speechInFlight: false,
    recordVoice: recorded,
    VOICE_WAKE_WORDS: [],
    voiceClock: () => now,
    document: { getElementById: () => null },
    updateMicrophoneControls: () => {},
    renderNotice: () => {},
    cancelSpeech: () => {},
    prepareVoiceDispatch: () => null,
    normalizeVoicePhrase: (raw: string) => raw.toLowerCase(),
    voicePhrasePreservingCase: (raw: string) => raw,
    dispatch: (text: string) => sent.push(text),
    clearTimeout: (id: number) => timers.delete(id),
    setTimeout: (run: () => void, ms: number) => {
      timers.set(next, { at: now + ms, run });
      return next++;
    },
  };
  const piecesOf = new Function(
    ...Object.keys(stubs),
    `${piece}; return { openAttention: openAttention, heardFinal: heardFinal, heardInterim: heardInterim };`,
  )(...Object.values(stubs)) as {
    openAttention(): void;
    heardInterim(text: string): void;
    heardFinal(result: { transcript: string; alternatives: string[] }): void;
  };
  piecesOf.openAttention();
  return {
    sent,
    talking: () => piecesOf.heardInterim("…"),
    hear: (transcript: string) => piecesOf.heardFinal({ transcript, alternatives: [] }),
    wait: (ms: number) => {
      now += ms;
      for (const [id, timer] of [...timers])
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
    },
  };
}

describe("a pause for breath in the middle of a sentence", () => {
  it("joins the two halves and sends them once", () => {
    const nolan = listening();
    nolan.hear("Remind me to ring Dan about");
    nolan.wait(1200);
    assert.deepEqual(nolan.sent, []);
    nolan.talking();
    nolan.wait(3000);
    nolan.hear("the backfill on Monday");
    assert.deepEqual(nolan.sent, ["Remind me to ring Dan about the backfill on Monday"]);
    nolan.wait(10_000);
    assert.equal(nolan.sent.length, 1);
  });

  it("drops a word he says again when he picks up, and the capital that comes with it", () => {
    for (const rest of ["About the backfill on Monday", "The backfill on Monday"]) {
      const nolan = listening();
      nolan.hear("Remind me to ring Dan about");
      nolan.talking();
      nolan.hear(rest);
      assert.deepEqual(nolan.sent, ["Remind me to ring Dan about the backfill on Monday"]);
    }
  });

  it("joins a question that has no question mark yet", () => {
    const nolan = listening();
    nolan.hear("How much concrete do I need");
    nolan.wait(1000);
    nolan.talking();
    nolan.hear("for six post holes?");
    assert.deepEqual(nolan.sent, ["How much concrete do I need for six post holes?"]);
  });

  it("sends the half on its own when nothing more comes", () => {
    const nolan = listening();
    nolan.hear("What's the best way to");
    nolan.wait(2600);
    assert.deepEqual(nolan.sent, ["What's the best way to"]);
  });

  it("does not slow down a finished sentence", () => {
    for (const said of [
      "What's on today?",
      "Remind me to ring Dan",
      "Add milk to the shopping list",
      "Yes",
      "I think so",
    ]) {
      const nolan = listening();
      nolan.hear(said);
      assert.deepEqual(nolan.sent, [said]);
    }
  });

  it("keeps the usual wait where the browser writes no question marks", () => {
    const nolan = listening(false);
    nolan.hear("what's on today");
    nolan.wait(650);
    assert.deepEqual(nolan.sent, ["what's on today"]);
  });
});
