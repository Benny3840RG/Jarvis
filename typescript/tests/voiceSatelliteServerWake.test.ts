import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { matchWakePhrase } from "../src/voice/satellite/wakePhrase.js";
import { voiceUtteranceForSession } from "../src/voice/voiceSafeWrite.js";

// The satellite gates the wake word itself, then the server checks it again. These must agree,
// or a command the satellite accepts would be refused (or worse, a stricter server check skipped).
describe("voice satellite — server wake check agrees", () => {
  it("produces turns the server itself treats as wake-authorised", () => {
    for (const text of [
      "Nolan, add a task, order bar oil.",
      "Hey Nolan, remind me to call Dave tomorrow at 7 am.",
      "Jarvis, any unpaid invoices?",
      "Nolen tick off the milk",
    ]) {
      const match = matchWakePhrase(text, { aliases: ["nolen"] });
      assert.equal(match.status, "command", text);
      if (match.status !== "command") continue;
      const prepared = voiceUtteranceForSession({
        transcript: match.transcript,
        heardTranscript: match.heardTranscript,
      });
      assert.equal(prepared.wakeAuthorized, true, text);
      assert.equal(prepared.transcript.toLowerCase(), match.transcript.toLowerCase(), text);
    }
  });
});
