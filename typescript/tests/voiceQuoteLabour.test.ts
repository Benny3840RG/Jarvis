import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { VoiceDirectWriter } from "../src/voice/voiceDirectWrite.js";
import { AbsentHardwareProvider } from "../src/voice/voiceHardware.js";
import { AuthoritativeVoiceQuoteEditSource } from "../src/voice/voiceQuoteEdit.js";
import {
  QUOTE_LABOUR_COMMAND,
  QUOTE_LABOUR_COMMAND_ID,
  classifyQuoteLabour,
  labourCents,
  parseSpokenNumber,
  spokenDollars,
} from "../src/voice/voiceQuoteLabour.js";
import { safeWriteArguments } from "../src/voice/voiceSafeWrite.js";
import { VoiceSession, type VoiceDispatch } from "../src/voice/voiceSession.js";
import { VoiceQuoteRepositoryFake } from "./support/voiceQuoteRepository.js";

const NOW = Date.parse("2026-12-15T01:00:00Z");

const SET_1042 = "on quote 1042 allow eight hours at a hundred an hour, leave materials open";
const READ_BACK_800 =
  "Quote Q-1042: labour 8 hours at $100 an hour = $800 ex GST. Materials not priced. GST not confirmed. Draft, not a final quote.";

function fixture(options: { status?: "draft" | "finalized" | "reviewed" } = {}) {
  const quotes = new VoiceQuoteRepositoryFake();
  quotes.seed({
    quoteId: "q-1042",
    number: "Q-1042",
    clientId: "client-smith",
    projectId: "job-deck",
    status: options.status ?? "draft",
    lineItems: [{ description: "Materials (to be priced)", quantity: 1, unitPrice: 0 }],
  });
  quotes.seed({ quoteId: "q-2001", number: "Q-2001", clientId: "client-jones" });
  const source = new AuthoritativeVoiceQuoteEditSource({
    quotes,
    clients: {
      get: async (id: string) =>
        ({
          "client-smith": { id, name: "Smith Fencing", contacts: [], createdAt: 1, updatedAt: 1 },
          "client-jones": { id, name: "Jones Builders", contacts: [], createdAt: 1, updatedAt: 1 },
        })[id] ?? null,
    },
    projects: {
      get: async (id: string) =>
        id === "job-deck"
          ? {
              id,
              clientId: "client-smith",
              title: "Back deck",
              status: "active" as const,
              createdAt: 1,
              updatedAt: 1,
            }
          : null,
    },
  });
  let now = NOW;
  const session = new VoiceSession({
    profile: "client",
    provider: new AbsentHardwareProvider(),
    quoteEdits: source,
    clock: () => now,
  });
  const writer = new VoiceDirectWriter({
    tasks: {} as never,
    reminders: {} as never,
    errands: {} as never,
    quotes,
    clock: () => now,
    undoWindowMs: 60_000,
  });
  const say = (transcript: string, alternatives?: string[]) =>
    session.handle({
      transcript,
      isFinal: true,
      wakeAuthorized: true,
      ...(alternatives ? { alternatives } : {}),
    });
  /** "Nolan confirm", then the save the HTTP layer performs on that confirmation. */
  const confirm = async () => {
    const confirmed = await say("confirm");
    assert.equal(confirmed.decision, "proposed");
    if (confirmed.decision !== "proposed" || !confirmed.capture) throw new Error("not proposed");
    return writer.write({
      session,
      sessionId: "s-1",
      projectId: "voice",
      command: confirmed.command,
      capture: confirmed.capture,
    });
  };
  return {
    quotes,
    session,
    writer,
    say,
    confirm,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function readBack(dispatch: VoiceDispatch): string | undefined {
  return "capture" in dispatch ? dispatch.capture?.quoteLabour?.readBack : undefined;
}

function reason(dispatch: VoiceDispatch): string {
  return dispatch.decision === "completion-unresolved" ? dispatch.reason : "";
}

describe("quote labour: spoken numbers and money", () => {
  it("reads words and digits", () => {
    const cases: Array<[string, number]> = [
      ["eight", 8],
      ["six", 6],
      ["a hundred", 100],
      ["one hundred", 100],
      ["one twenty", 120],
      ["one hundred and twenty", 120],
      ["a hundred and twenty five", 125],
      ["7.5", 7.5],
      ["seven and a half", 7.5],
      ["seven point five", 7.5],
      ["$100", 100],
      ["120", 120],
      ["$1,250.50", 1250.5],
      ["twelve", 12],
      ["ninety", 90],
    ];
    for (const [spoken, value] of cases) assert.equal(parseSpokenNumber(spoken), value, spoken);
  });

  it("refuses what is not a single number", () => {
    for (const spoken of ["", "lots", "eight or nine", "-5", "1.234", "a", "hundred and"]) {
      assert.equal(parseSpokenNumber(spoken), undefined, spoken);
    }
  });

  it("computes labour in whole cents and says dollars plainly", () => {
    assert.equal(labourCents(8, 10_000), 80_000);
    assert.equal(labourCents(7.5, 12_050), 90_375);
    assert.equal(labourCents(0.1, 3), 0);
    assert.equal(spokenDollars(80_000), "$800");
    assert.equal(spokenDollars(90_375), "$903.75");
    assert.equal(spokenDollars(125_050), "$1,250.50");
  });
});

describe("quote labour: grammar", () => {
  it("captures the quote, hours and rate from the scenario sentence", () => {
    assert.deepEqual(classifyQuoteLabour(SET_1042), {
      status: "set",
      reference: "1042",
      hours: 8,
      rate: 100,
    });
    assert.deepEqual(
      classifyQuoteLabour("on the smith quote, allow 7.5 hours at one twenty an hour"),
      {
        status: "set",
        reference: "smith",
        hours: 7.5,
        rate: 120,
      },
    );
  });

  it("captures corrections, with the unit when one is spoken", () => {
    assert.deepEqual(classifyQuoteLabour("actually make that six. what changed"), {
      status: "correct",
      value: 6,
    });
    assert.deepEqual(classifyQuoteLabour("change it to 7 hours"), {
      status: "correct",
      value: 7,
      unit: "hours",
    });
    assert.deepEqual(classifyQuoteLabour("make the rate 120"), {
      status: "correct",
      value: 120,
      unit: "rate",
    });
    assert.deepEqual(classifyQuoteLabour("make that one twenty an hour"), {
      status: "correct",
      value: 120,
      unit: "rate",
    });
  });

  it("asks again when the figure's unit contradicts the one named", () => {
    for (const said of [
      "make the rate six hours",
      "change the rate to 6 hours",
      "make the hours 120 an hour",
      "make the hours $120",
      "make the hours 120 dollars",
    ]) {
      assert.deepEqual(classifyQuoteLabour(said), { status: "unreadable", kind: "correct" }, said);
    }
    assert.deepEqual(classifyQuoteLabour("make the hours 6 hours"), {
      status: "correct",
      value: 6,
      unit: "hours",
    });
    assert.deepEqual(classifyQuoteLabour("make the rate $120 an hour"), {
      status: "correct",
      value: 120,
      unit: "rate",
    });
  });

  it("reports a figure it could not read, and ignores other speech", () => {
    assert.equal(
      classifyQuoteLabour("on quote 1042 allow lots of hours at a hundred an hour").status,
      "unreadable",
    );
    assert.equal(classifyQuoteLabour("make that blue").status, "unreadable");
    assert.equal(classifyQuoteLabour("add a task: make that six").status, "none");
    assert.equal(classifyQuoteLabour("send quote 1042").status, "none");
  });
});

describe("quote labour: read-back before anything is saved", () => {
  it("reads back 8 h x $100 = $800 ex GST and saves nothing until confirm", async () => {
    const { quotes, say } = fixture();
    const heard = await say(SET_1042);
    assert.equal(heard.decision, "awaiting-confirmation");
    assert.equal("command" in heard && heard.command.id, QUOTE_LABOUR_COMMAND_ID);
    assert.equal(readBack(heard), READ_BACK_800);
    assert.deepEqual(quotes.calls, []);
    assert.equal(quotes.snapshots.get("q-1042")?.revision.lineItems.length, 1);
  });

  it("saves on confirm, keeps the materials line, and computes the totals in the quote", async () => {
    const { quotes, say, confirm } = fixture();
    await say(SET_1042);
    const saved = await confirm();
    assert.equal(saved.status, "saved");
    const revision = quotes.snapshots.get("q-1042")?.revision;
    assert.deepEqual(revision?.lineItems, [
      { description: "Materials (to be priced)", quantity: 1, unitPrice: 0 },
      { description: "Labour", quantity: 8, unitPrice: 100 },
    ]);
    assert.equal(revision?.status, "draft");
    assert.equal(revision?.subtotal, 800);
  });

  it("cancel saves nothing and leaves nothing to correct", async () => {
    const { quotes, say } = fixture();
    await say(SET_1042);
    assert.equal((await say("cancel")).decision, "cancelled");
    assert.deepEqual(quotes.calls, []);
    const correction = await say("actually make that six");
    assert.equal(correction.decision, "completion-unresolved");
    assert.match(reason(correction), /\?$/);
  });

  it("says GST is recorded only when the quote record has a rate", async () => {
    const { quotes, say } = fixture();
    quotes.seed({ quoteId: "q-1042", number: "Q-1042", taxRate: 0.1 });
    assert.match(readBack(await say(SET_1042)) ?? "", /GST 10% as recorded on the quote\./);
  });
});

describe("quote labour: corrections", () => {
  it("“make that six” after a save reads back $600, down $200 from $800, and keeps the rate", async () => {
    const { quotes, say, confirm } = fixture();
    await say(SET_1042);
    await confirm();
    const corrected = await say("actually make that six. What changed?");
    assert.equal(corrected.decision, "awaiting-confirmation");
    assert.equal(
      readBack(corrected),
      "Quote Q-1042: labour 6 hours at $100 an hour = $600 ex GST, down $200 from $800. Materials not priced. GST not confirmed. Draft, not a final quote.",
    );
    assert.equal((await confirm()).status, "saved");
    assert.deepEqual(quotes.snapshots.get("q-1042")?.revision.lineItems[1], {
      description: "Labour",
      quantity: 6,
      unitPrice: 100,
    });
  });

  it("keeps the rest of an existing labour line, description included", async () => {
    const { quotes, say, confirm } = fixture();
    quotes.seed({
      quoteId: "q-1042",
      number: "Q-1042",
      lineItems: [{ description: "Labour - deck framing", quantity: 4, unitPrice: 100 }],
    });
    const heard = await say(SET_1042);
    assert.match(readBack(heard) ?? "", /= \$800 ex GST, up \$400 from \$400\./);
    await confirm();
    assert.deepEqual(quotes.snapshots.get("q-1042")?.revision.lineItems, [
      { description: "Labour - deck framing", quantity: 8, unitPrice: 100 },
    ]);
  });

  it("a correction before confirm replaces the unsaved read-back and says so", async () => {
    const { quotes, say } = fixture();
    await say(SET_1042);
    const corrected = await say("make that six");
    assert.match(
      readBack(corrected) ?? "",
      /= \$600 ex GST\. That replaces the \$800 I read back, which was not saved\./,
    );
    assert.deepEqual(quotes.calls, []);
  });

  it("a stated unit picks the rate", async () => {
    const { say, confirm } = fixture();
    await say(SET_1042);
    await confirm();
    const corrected = await say("make that one twenty an hour");
    assert.match(
      readBack(corrected) ?? "",
      /labour 8 hours at \$120 an hour = \$960 ex GST, up \$160 from \$800/,
    );
  });

  it("asks one short question and arms nothing when nothing was changed in this session", async () => {
    const { session, say } = fixture();
    const out = await say("actually make that six");
    assert.equal(out.decision, "completion-unresolved");
    assert.equal(reason(out), "Which quote, and is 6 the hours or the rate?");
    assert.equal(session.pending(), undefined);
  });

  it("forgets the last change on a profile switch and on reset", async () => {
    const { session, say } = fixture();
    await say(SET_1042);
    session.setProfile("workshop");
    session.setProfile("client");
    assert.equal((await say("make that six")).decision, "completion-unresolved");
    await say(SET_1042);
    session.reset();
    assert.equal((await say("make that six")).decision, "completion-unresolved");
  });

  it("forgets the last change after ten minutes", async () => {
    const { say, advance } = fixture();
    await say(SET_1042);
    advance(10 * 60_000 + 1);
    assert.equal((await say("make that six")).decision, "completion-unresolved");
  });
});

describe("quote labour: naming the quote", () => {
  it("finds the quote by its client or job name when exactly one open quote matches", async () => {
    const byClient = await fixture().say(
      "on the smith fencing quote allow eight hours at a hundred an hour",
    );
    assert.equal(readBack(byClient), READ_BACK_800);
    const byJob = await fixture().say(
      "on the back deck quote allow eight hours at a hundred an hour",
    );
    assert.equal(readBack(byJob), READ_BACK_800);
  });

  it("zero or two matches arm nothing and ask one short question", async () => {
    const none = fixture();
    const missing = await none.say("on quote 9999 allow eight hours at a hundred an hour");
    assert.equal(missing.decision, "completion-unresolved");
    assert.match(reason(missing), /\?$/);
    assert.equal(none.session.pending(), undefined);

    const two = fixture();
    two.quotes.seed({ quoteId: "q-b1042", number: "B-1042" });
    const tie = await two.say(SET_1042);
    assert.equal(tie.decision, "completion-unresolved");
    assert.match(reason(tie), /Which one\?$/);
    assert.equal(two.session.pending(), undefined);

    const answered = fixture();
    answered.quotes.seed({ quoteId: "q-1042", number: "Q-1042", commercialStatus: "accepted" });
    assert.equal((await answered.say(SET_1042)).decision, "completion-unresolved");
  });

  it("refuses a quote in review and two labour lines, arming nothing", async () => {
    const review = fixture({ status: "reviewed" });
    assert.match(reason(await review.say(SET_1042)), /review/);
    assert.equal(review.session.pending(), undefined);
    const two = fixture();
    two.quotes.seed({
      quoteId: "q-1042",
      number: "Q-1042",
      lineItems: [
        { description: "Labour day 1", quantity: 8, unitPrice: 90 },
        { description: "Labour day 2", quantity: 8, unitPrice: 90 },
      ],
    });
    assert.match(reason(await two.say(SET_1042)), /2 labour lines/);
    assert.equal(two.session.pending(), undefined);
  });

  it("never reprices a line that covers more than labour, and says why", async () => {
    for (const description of [
      "Labour and materials",
      "Labour & material supply",
      "Supply and install, incl. labour",
      "Labour + parts",
    ]) {
      const mixed = fixture();
      mixed.quotes.seed({
        quoteId: "q-1042",
        number: "Q-1042",
        lineItems: [{ description, quantity: 1, unitPrice: 1500 }],
      });
      const out = await mixed.say(SET_1042);
      assert.equal(out.decision, "completion-unresolved", description);
      assert.match(reason(out), /covers more than labour/);
      assert.equal(mixed.session.pending(), undefined);
    }
  });

  it("is not available without the quote register, or without the wake word", async () => {
    const offline = new VoiceSession({ profile: "client", provider: new AbsentHardwareProvider() });
    const out = await offline.handle({ transcript: SET_1042, isFinal: true, wakeAuthorized: true });
    assert.equal(out.decision, "completion-unresolved");
    assert.match(reason(out), /not connected/);
    const { session } = fixture();
    const unwoken = await session.handle({ transcript: SET_1042, isFinal: true });
    assert.equal(unwoken.decision, "unrecognized");
  });
});

describe("quote labour: recogniser disagreement", () => {
  it("a different figure in an alternative makes the turn ambiguous and arms nothing", async () => {
    const { session, say } = fixture();
    const out = await say(SET_1042, [
      "on quote 1042 allow eighteen hours at a hundred an hour leave materials open",
    ]);
    assert.equal(out.decision, "completion-unresolved");
    assert.match(reason(out), /two different/);
    assert.equal(session.pending(), undefined);
  });

  it("matching alternatives still arm", async () => {
    const { say } = fixture();
    const out = await say(SET_1042, ["on quote 1042 allow 8 hours at $100 an hour"]);
    assert.equal(out.decision, "awaiting-confirmation");
  });

  it("a correction heard two ways arms nothing", async () => {
    const { session, say, confirm } = fixture();
    await say(SET_1042);
    await confirm();
    const out = await say("make that six", ["make that sixty"]);
    assert.equal(out.decision, "completion-unresolved");
    assert.equal(session.pending(), undefined);
  });

  it("a confirm with a quote-change alternative is ambiguous", async () => {
    const { session, say } = fixture();
    await say(SET_1042);
    const out = await say("confirm", ["make that six"]);
    assert.equal(out.decision, "ambiguous");
    assert.equal(session.pending(), undefined);
  });
});

describe("quote labour: finalized quotes are forked, never edited", () => {
  it("reads back the new revision and leaves the finalized one as it was", async () => {
    const { quotes, say, confirm } = fixture({ status: "finalized" });
    const finalized = structuredClone(quotes.snapshots.get("q-1042"));
    const heard = await say(SET_1042);
    assert.match(
      readBack(heard) ?? "",
      /Quote Q-1042 is finalized, so this goes on a new draft, revision 2; revision 1 stays as it was\./,
    );
    assert.equal((await confirm()).status, "saved");
    assert.deepEqual(quotes.calls, ["fork:q-1042:r1", "updateDraft:q-1042:r2"]);
    assert.deepEqual(quotes.history[0], finalized);
    const current = quotes.snapshots.get("q-1042");
    assert.equal(current?.revision.revision, 2);
    assert.equal(current?.revision.status, "draft");
    assert.equal(current?.revision.subtotal, 800);

    // The correction edits that new draft; it does not fork again.
    await say("make that six");
    await confirm();
    assert.deepEqual(quotes.calls.slice(2), ["updateDraft:q-1042:r2"]);
  });
});

describe("quote labour: the write and undo", () => {
  it("refuses when the quote changed after the read-back", async () => {
    const { quotes, say, confirm } = fixture();
    await say(SET_1042);
    const current = quotes.snapshots.get("q-1042");
    if (!current) throw new Error("missing");
    await quotes.updateDraft({
      quoteId: "q-1042",
      revision: 1,
      expectedAggregateVersion: current.aggregate.aggregateVersion,
      expectedRevisionVersion: current.revision.revisionVersion,
      patch: { lineItems: [{ description: "Labour", quantity: 2, unitPrice: 50 }] },
    });
    const saved = await confirm();
    assert.equal(saved.status, "refused");
    assert.match(saved.status === "refused" ? saved.reason : "", /changed since/);
  });

  it("refuses when anything else on the quote changed after the read-back", async () => {
    for (const patch of [
      // materials priced after NOLAN said "Materials not priced"
      {
        lineItems: [{ description: "Materials (to be priced)", quantity: 1, unitPrice: 450 }],
      },
      // GST recorded after NOLAN said "GST not confirmed"
      { taxRate: 0.1 },
    ]) {
      const { quotes, say, confirm } = fixture();
      await say(SET_1042);
      const current = quotes.snapshots.get("q-1042");
      if (!current) throw new Error("missing");
      await quotes.updateDraft({
        quoteId: "q-1042",
        revision: 1,
        expectedAggregateVersion: current.aggregate.aggregateVersion,
        expectedRevisionVersion: current.revision.revisionVersion,
        patch,
      });
      const before = structuredClone(quotes.snapshots.get("q-1042"));
      const saved = await confirm();
      assert.equal(saved.status, "refused", JSON.stringify(patch));
      assert.match(saved.status === "refused" ? saved.reason : "", /changed since I read it back/);
      assert.deepEqual(quotes.snapshots.get("q-1042"), before, "nothing saved");
    }
  });

  it("“Nolan undo” puts the labour back exactly as it was", async () => {
    const { quotes, say, confirm, writer, session } = fixture();
    await say(SET_1042);
    await confirm();
    const undone = await writer.undo(session);
    assert.equal(undone.status, "undone");
    assert.deepEqual(quotes.snapshots.get("q-1042")?.revision.lineItems, [
      { description: "Materials (to be priced)", quantity: 1, unitPrice: 0 },
    ]);
  });

  it("only the confirmed capture's exact fields reach the write", () => {
    const capture = {
      title: "Q-1042",
      targetId: "q-1042",
      targetRevision: 1,
      quoteLabour: {
        revisionVersion: 3,
        hours: 8,
        rateCents: 10_000,
        amountCents: 80_000,
        fork: false,
        readBack: READ_BACK_800,
      },
    };
    assert.deepEqual(safeWriteArguments(QUOTE_LABOUR_COMMAND, capture), {
      quoteId: "q-1042",
      revision: 1,
      revisionVersion: 3,
      hours: 8,
      rateCents: 10_000,
      fork: false,
    });
    // The amount must be the whole-cent product the owner heard.
    assert.equal(
      safeWriteArguments(QUOTE_LABOUR_COMMAND, {
        ...capture,
        quoteLabour: { ...capture.quoteLabour, amountCents: 1 },
      }),
      undefined,
    );
    assert.equal(
      safeWriteArguments(QUOTE_LABOUR_COMMAND, { ...capture, recipient: "Smith" }),
      undefined,
    );
    // Without the revision version it was read from, nothing can be checked, so nothing is written.
    const { revisionVersion: _unused, ...unbound } = capture.quoteLabour;
    void _unused;
    assert.equal(
      safeWriteArguments(QUOTE_LABOUR_COMMAND, {
        ...capture,
        quoteLabour: unbound as typeof capture.quoteLabour,
      }),
      undefined,
    );
  });
});
