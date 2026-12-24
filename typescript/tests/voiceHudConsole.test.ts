import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const html = bundleHud();

/** Extract the voice-console inline block and expose its pure functions. */
function loadVoiceLogic(): {
  normalizeVoicePhrase: (raw: unknown) => string;
  voiceCapabilities: (view: unknown) => { recognition: boolean; synthesis: boolean };
  voiceWakeGate: (
    raw: string,
    isFinal: boolean,
    wakeWord?: string,
  ) => { status: string; transcript?: string; isFinal?: boolean };
  prepareVoiceDispatch: (
    raw: string,
    isFinal: boolean,
    alternatives?: string[],
    wakeWord?: string,
  ) => { transcript: string; isFinal: boolean; alternatives: string[] } | null;
  finalVoiceRecognition: (event: unknown) => { transcript: string; alternatives: string[] } | null;
  describeVoiceDispatch: (
    dispatch: { decision: string; answer?: string; reason?: string; reply?: string } | null,
  ) => { label: string; tone: string };
  voiceLatencyMs: (startedAt: unknown, endedAt: unknown) => number | null;
} {
  const match = html.match(/\/\/ BEGIN voice-console[\s\S]*?\/\/ END voice-console/);
  assert.ok(match, "voice-console block not found in dashboard HTML");
  // The block ends in a line comment, so the return must start on a new line.
  const factory = new Function(
    `"use strict"; ${match[0]}\n return { normalizeVoicePhrase, voiceCapabilities, voiceWakeGate, prepareVoiceDispatch, finalVoiceRecognition, describeVoiceDispatch, voiceLatencyMs };`,
  );
  return factory();
}

describe("voice HUD console logic (extracted from dashboard-v1.html)", () => {
  const logic = loadVoiceLogic();

  it("normalises phrases the same way the server does", () => {
    assert.equal(logic.normalizeVoicePhrase("  Jarvis   WINCH up! "), "jarvis winch up");
  });

  it("detects speech recognition and synthesis capabilities from the window", () => {
    assert.deepEqual(
      logic.voiceCapabilities({ SpeechRecognition: function () {}, speechSynthesis: {} }),
      {
        recognition: true,
        synthesis: true,
      },
    );
    assert.deepEqual(logic.voiceCapabilities({}), { recognition: false, synthesis: false });
    assert.deepEqual(logic.voiceCapabilities({ webkitSpeechRecognition: function () {} }), {
      recognition: true,
      synthesis: false,
    });
  });

  describe("wake-word gate", () => {
    it("ignores an utterance without the wake word", () => {
      assert.equal(logic.voiceWakeGate("winch up", true).status, "idle");
    });

    it("reports awake when only the wake word is spoken", () => {
      assert.equal(logic.voiceWakeGate("Jarvis", true).status, "awake");
    });

    it("extracts the command after the wake word and preserves finality", () => {
      const gate = logic.voiceWakeGate("Jarvis winch up.", true);
      assert.equal(gate.status, "command");
      assert.equal(gate.transcript, "winch up");
      assert.equal(gate.isFinal, true);
    });

    it("hears the wake word after a short greeting, like the server does", () => {
      const morning = logic.voiceWakeGate("Morning, Nolan. What actually needs me today?", true);
      assert.equal(morning.status, "command");
      assert.equal(morning.transcript, "What actually needs me today");
      assert.equal(logic.voiceWakeGate("G'day Nolan, give me the rundown", true).status, "command");
      assert.equal(logic.voiceWakeGate("Hey Nolan", true).status, "awake");
      const prepared = logic.prepareVoiceDispatch(
        "Good morning Nolan, what needs me today",
        true,
        [],
      );
      assert.ok(prepared);
      assert.equal(prepared.transcript, "what needs me today");
      // Only a fixed list of greetings: other leading words still leave it idle.
      assert.equal(
        logic.voiceWakeGate("Morning everyone, Nolan give me the rundown", true).status,
        "idle",
      );
      assert.equal(logic.voiceWakeGate("I asked Nolan to send it", true).status, "idle");
      assert.equal(logic.voiceWakeGate("Morning", true).status, "idle");
    });

    it("does not treat a word merely containing the wake word as awake", () => {
      assert.equal(logic.voiceWakeGate("jarvisland tour", true).status, "idle");
      assert.equal(logic.voiceWakeGate("Jarvisx add a task", true).status, "idle");
    });

    it("treats punctuation or whitespace right after the wake word as a separator", () => {
      for (const raw of [
        "Jarvis, add a task",
        "Jarvis! add a task",
        "Jarvis. add a task",
        "Jarvis? add a task",
        "Jarvis; add a task",
        "Jarvis: add a task",
      ]) {
        const gate = logic.voiceWakeGate(raw, true);
        assert.equal(gate.status, "command", raw);
        assert.equal(gate.transcript, "add a task", raw);
      }
      for (const raw of ["Jarvis", "Jarvis,", "Jarvis.", "Jarvis?", "Jarvis!"]) {
        assert.equal(logic.voiceWakeGate(raw, true).status, "awake", raw);
      }
    });

    it("wakes on the spoken NOLAN wake word from the microphone, keeping legacy Jarvis", () => {
      for (const raw of ["Nolan, add a task: order bar oil", "nolan add a task: order bar oil"]) {
        const gate = logic.voiceWakeGate(raw, true);
        assert.equal(gate.status, "command", raw);
        assert.equal(gate.transcript, "add a task: order bar oil", raw);
      }
      const cased = logic.voiceWakeGate("Nolan, add a task: call Dave about the BMW.", true);
      assert.equal(cased.status, "command");
      assert.equal(cased.transcript, "add a task: call Dave about the BMW");
      assert.equal(logic.voiceWakeGate("Nolan", true).status, "awake");
      assert.equal(logic.voiceWakeGate("Jarvis winch up", true).status, "command");
      assert.equal(logic.voiceWakeGate("Nolanx add a task", true).status, "idle");
      assert.equal(logic.voiceWakeGate("nolanland tour", true).status, "idle");
      const prepared = logic.prepareVoiceDispatch("Nolan, any unpaid invoices?", true, [
        "Nolan any unpaid invoices",
      ]);
      assert.equal(prepared?.transcript, "any unpaid invoices");
      assert.deepEqual(prepared?.alternatives, ["any unpaid invoices"]);
    });

    it("never prepares a bare confirm or cancel for microphone dispatch", () => {
      assert.equal(logic.prepareVoiceDispatch("confirm", true), null);
      assert.equal(logic.prepareVoiceDispatch("cancel", true), null);
    });

    it("strips the wake word from the top hypothesis and every alternative", () => {
      assert.deepEqual(
        logic.prepareVoiceDispatch("Jarvis confirm", true, [
          "Jarvis confirm command",
          "Jarvis cancel",
        ]),
        {
          transcript: "confirm",
          isFinal: true,
          alternatives: ["confirm command", "cancel"],
          heardTranscript: "Jarvis confirm",
        },
      );
    });
  });

  it("preserves final browser recognition alternatives for server arbitration", () => {
    const result = Object.assign(
      [
        { transcript: "Jarvis confirm" },
        { transcript: "Jarvis cancel" },
        { transcript: "service confirm" },
      ],
      { isFinal: true },
    );

    assert.deepEqual(logic.finalVoiceRecognition({ resultIndex: 0, results: [result] }), {
      transcript: "Jarvis confirm",
      alternatives: ["Jarvis cancel", "service confirm"],
    });
  });

  describe("dispatch description", () => {
    it("marks disconnected query providers as unavailable, never a successful answer", () => {
      const info = logic.describeVoiceDispatch({ decision: "query-unavailable" });
      assert.equal(info.tone, "warn");
      assert.match(info.label, /can't check that right now/i);
    });

    it("speaks an authoritative answer and a named source failure as a warning", () => {
      const answered = logic.describeVoiceDispatch({
        decision: "answered",
        answer: "No unpaid invoices.",
      });
      assert.equal(answered.tone, "ok");
      assert.equal(answered.label, "No unpaid invoices.");
      const failed = logic.describeVoiceDispatch({
        decision: "query-unavailable",
        reason: "Invoice records are unavailable.",
      });
      assert.equal(failed.tone, "warn");
      assert.equal(failed.label, "Invoice records are unavailable.");
      const blank = logic.describeVoiceDispatch({ decision: "answered", answer: "  " });
      assert.equal(blank.tone, "warn");
    });

    it("marks unavailable actuation as a warning, never success", () => {
      const info = logic.describeVoiceDispatch({ decision: "actuation-unavailable" });
      assert.equal(info.tone, "warn");
      assert.match(info.label, /unavailable|failed closed|can't reach|didn't do anything/i);
    });

    it("shows a pending tone while awaiting confirmation", () => {
      assert.equal(
        logic.describeVoiceDispatch({ decision: "awaiting-confirmation" }).tone,
        "pending",
      );
    });

    it("describes a governed propose as proposed, not approved", () => {
      const info = logic.describeVoiceDispatch({ decision: "proposed" });
      assert.match(info.label, /waiting for your approval/i);
      assert.doesNotMatch(info.label, /approved|executed/i);
    });

    it("speaks a safe-write reason instead of claiming a proposal was staged", () => {
      const info = logic.describeVoiceDispatch({
        decision: "proposed",
        reason: "Safe write was not staged: the wake word was not heard.",
      });
      assert.match(info.label, /wake word/i);
      assert.doesNotMatch(info.label, /approved|executed/i);
    });

    it("preserves authoritative reply bytes, including a trailing space", () => {
      const reply = `${"x".repeat(599)} `;
      const info = logic.describeVoiceDispatch({ decision: "conversation", reply });
      assert.equal(info.label, reply);
      assert.equal(info.label.length, 600);
      assert.equal(
        logic.describeVoiceDispatch({ decision: "conversation", reply: "  " }).tone,
        "warn",
      );
    });

    it("falls back safely for an unknown decision", () => {
      assert.equal(logic.describeVoiceDispatch({ decision: "nonsense" }).tone, "muted");
    });
  });

  it("reports measured dispatch latency without inventing a sample", () => {
    assert.equal(logic.voiceLatencyMs(10, 42.345), 32.3);
    assert.equal(logic.voiceLatencyMs(42, 10), null);
    assert.equal(logic.voiceLatencyMs("not-a-number", 10), null);
    assert.match(html, /id="voice-latency">Dispatch latency: no sample yet\./);
  });

  it("boots the voice console before the dashboard IIFE closes", () => {
    const bootstrap = html.lastIndexOf("setupVoiceConsole();");
    const dashboardClosure = html.lastIndexOf("})();");
    assert.ok(bootstrap >= 0, "voice console bootstrap call not found");
    assert.ok(
      bootstrap < dashboardClosure,
      "voice console bootstrap must remain in function scope",
    );
  });

  it("keeps the whole inline dashboard script syntactically valid", () => {
    const openingTag = "<script>";
    const closingTag = "</script>";
    const start = html.indexOf(openingTag);
    const end = html.lastIndexOf(closingTag);
    assert.ok(start >= 0 && end > start, "inline script not found");
    const script = html.slice(start + openingTag.length, end);
    assert.doesNotThrow(() => new Function(script), "inline dashboard script must parse");
  });
});

describe("voice HUD dictation read-back", () => {
  const logic = loadVoiceLogic();
  const taskCommand = {
    id: "client.capture-task",
    proposes: { tool: "tasks", operation: "create" },
  };
  const reminderCommand = {
    id: "client.follow-up-reminder",
    proposes: { tool: "reminders", operation: "create" },
  };

  it("reads the captured task back before anything is staged", () => {
    const info = logic.describeVoiceDispatch({
      decision: "awaiting-confirmation",
      command: taskCommand,
      capture: { title: "Order bar oil", category: "work" },
    } as never);
    assert.equal(info.tone, "pending");
    assert.match(info.label, /^Add task “Order bar oil” \(work\)\?/);
    assert.match(info.label, /Nolan confirm/);
  });

  it("reads a dictated errand back as an errand, not a reminder", () => {
    const errandCommand = {
      id: "client.capture-errand",
      proposes: { tool: "errands", operation: "create" },
    };
    const pending = logic.describeVoiceDispatch({
      decision: "awaiting-confirmation",
      command: errandCommand,
      capture: { title: "Silicone for the deck" },
    } as never);
    assert.equal(pending.tone, "pending");
    assert.match(pending.label, /^Add errand “Silicone for the deck”\? Say “Nolan confirm”/);
    const staged = logic.describeVoiceDispatch({
      decision: "proposed",
      command: errandCommand,
      capture: { title: "Silicone for the deck" },
      toolActionId: "voice-safe-write:v1:abc",
    } as never);
    assert.match(
      staged.label,
      /^Okay\. I've asked for your approval to add errand “Silicone for the deck”\. Nothing is created until you approve it\.$/,
    );
  });

  it("reads a spoken completion back and says when nothing was marked done", () => {
    const completeTask = {
      id: "client.complete-task",
      proposes: { tool: "tasks", operation: "complete" },
    };
    const ask = logic.describeVoiceDispatch({
      decision: "awaiting-confirmation",
      command: completeTask,
      capture: { title: "Order bar oil", targetId: "t1" },
    } as never);
    assert.equal(ask.tone, "pending");
    assert.match(ask.label, /^Mark task “Order bar oil” done\? Say “Nolan confirm”/);
    const staged = logic.describeVoiceDispatch({
      decision: "proposed",
      command: {
        id: "client.complete-errand",
        proposes: { tool: "errands", operation: "complete" },
      },
      capture: { title: "Milk", targetId: "e1" },
      toolActionId: "voice-safe-write:v1:abc",
    } as never);
    assert.match(
      staged.label,
      /^Okay\. I've asked for your approval to mark errand “Milk” done\. Nothing changes/,
    );
    const unresolved = logic.describeVoiceDispatch({
      decision: "completion-unresolved",
      reason: "2 open items match “Oil”. Say more of the title.",
    } as never);
    assert.equal(unresolved.tone, "warn");
    assert.equal(
      unresolved.label,
      "Nothing marked done. 2 open items match “Oil”. Say more of the title.",
    );
  });

  it("reads a spoken reminder cancellation back and says when nothing was cancelled", () => {
    const cancelReminder = {
      id: "client.cancel-reminder",
      proposes: { tool: "reminders", operation: "cancel" },
    };
    const ask = logic.describeVoiceDispatch({
      decision: "awaiting-confirmation",
      command: cancelReminder,
      capture: { title: "Order bar oil", targetId: "r1" },
    } as never);
    assert.equal(ask.tone, "pending");
    assert.match(ask.label, /^Cancel reminder “Order bar oil”\? Say “Nolan confirm”/);
    const staged = logic.describeVoiceDispatch({
      decision: "proposed",
      command: cancelReminder,
      capture: { title: "Order bar oil", targetId: "r1" },
      toolActionId: "voice-safe-write:v1:abc",
    } as never);
    assert.match(
      staged.label,
      /^Okay\. I've asked for your approval to cancel reminder “Order bar oil”\. Nothing changes/,
    );
    const unresolved = logic.describeVoiceDispatch({
      decision: "completion-unresolved",
      command: cancelReminder,
      reason: "No reminder matches “Sprocket”.",
    } as never);
    assert.equal(unresolved.tone, "warn");
    assert.equal(unresolved.label, "Nothing cancelled. No reminder matches “Sprocket”.");
  });

  it("reads a spoken errand removal back and says when nothing was removed", () => {
    const removeErrand = {
      id: "client.remove-errand",
      proposes: { tool: "errands", operation: "remove" },
    };
    const ask = logic.describeVoiceDispatch({
      decision: "awaiting-confirmation",
      command: removeErrand,
      capture: { title: "Milk", targetId: "e1" },
    } as never);
    assert.match(ask.label, /^Remove errand “Milk” from the list\? Say “Nolan confirm”/);
    const staged = logic.describeVoiceDispatch({
      decision: "proposed",
      command: removeErrand,
      capture: { title: "Milk", targetId: "e1" },
      toolActionId: "voice-safe-write:v1:abc",
    } as never);
    assert.match(
      staged.label,
      /^Okay\. I've asked for your approval to remove errand “Milk”\. Nothing changes/,
    );
    const unresolved = logic.describeVoiceDispatch({
      decision: "completion-unresolved",
      command: removeErrand,
      reason: "No open errand matches “Sprocket”.",
    } as never);
    assert.equal(unresolved.label, "Nothing removed. No open errand matches “Sprocket”.");
  });

  it("reads a spoken reschedule back with the new time and says when nothing was rescheduled", () => {
    const rescheduleReminder = {
      id: "client.reschedule-reminder",
      proposes: { tool: "reminders", operation: "reschedule" },
    };
    const capture = {
      title: "Order bar oil",
      targetId: "r1",
      dueRaw: "friday at 9 am",
      dueAt: Date.UTC(2026, 10, 19, 22, 0),
      dueTimezone: "Australia/Sydney",
    };
    const ask = logic.describeVoiceDispatch({
      decision: "awaiting-confirmation",
      command: rescheduleReminder,
      capture,
    } as never);
    assert.match(
      ask.label,
      /^Reschedule reminder “Order bar oil” due Fri, 20 Nov, 9:00 am\? Say “Nolan confirm”/,
    );
    const staged = logic.describeVoiceDispatch({
      decision: "proposed",
      command: rescheduleReminder,
      capture,
      toolActionId: "voice-safe-write:v1:abc",
    } as never);
    assert.match(
      staged.label,
      /^Okay\. I've asked for your approval to reschedule reminder “Order bar oil”\. Nothing changes/,
    );
    const unresolved = logic.describeVoiceDispatch({
      decision: "completion-unresolved",
      command: rescheduleReminder,
      reason: "Rescheduling reminders by voice is turned off on this server.",
    } as never);
    assert.match(unresolved.label, /^Nothing rescheduled\. Rescheduling reminders by voice/);
  });

  it("says a confirmed dictation is staged for approval, not done", () => {
    const info = logic.describeVoiceDispatch({
      decision: "proposed",
      command: reminderCommand,
      capture: { title: "Call dave" },
      toolActionId: "voice-safe-write:v1:abc",
    } as never);
    assert.equal(info.tone, "ok");
    assert.match(info.label, /I've asked for your approval to add reminder “Call dave”/);
    assert.match(info.label, /Nothing is created until you approve it/);
  });

  it("reads a reminder's resolved due time back, or says no time is set", () => {
    const dated = logic.describeVoiceDispatch({
      decision: "awaiting-confirmation",
      command: reminderCommand,
      capture: {
        title: "Call dave",
        dueRaw: "tomorrow at 7 am",
        dueAt: Date.parse("2026-11-15T20:00:00.000Z"),
        dueTimezone: "Australia/Melbourne",
      },
    } as never);
    assert.match(dated.label, /^Add reminder “Call dave” due Mon,? 16 Nov,? 7:00\s?am\?/i);
    const undated = logic.describeVoiceDispatch({
      decision: "awaiting-confirmation",
      command: reminderCommand,
      capture: { title: "Check the oven", dueRaw: "at 7" },
    } as never);
    assert.match(undated.label, /due “at 7” \(no time set — say am or pm\)/);
  });

  it("still surfaces the not-staged reason for a confirmed dictation", () => {
    const info = logic.describeVoiceDispatch({
      decision: "proposed",
      command: taskCommand,
      capture: { title: "Order bar oil", category: "personal" },
      reason: "Safe write was not staged: the tool-action target is not commissioned.",
    } as never);
    assert.equal(info.tone, "warn");
    assert.match(info.label, /not commissioned/);
  });
});
