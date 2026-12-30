import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { Project } from "../src/projects/project.js";
import type { QuoteRepository } from "../src/quotes/quoteRepository.js";
import { approvedScopeFromQuotes } from "../src/workbench/approvedScope.js";
import { parseWorkbenchUtterance, quoteLabourSentence } from "../src/workbench/workbenchGrammar.js";
import { relativeDay, WorkbenchService } from "../src/workbench/workbenchService.js";
import {
  InMemoryWorkbenchStore,
  JsonWorkbenchStore,
  type WorkbenchStore,
} from "../src/workbench/workbenchStore.js";
import { VoiceQuoteRepositoryFake } from "./support/voiceQuoteRepository.js";

// All names and figures are synthetic.
const TZ = "Australia/Melbourne";
// 4:10 pm Monday 14 Dec 2026 in Melbourne (AEDT, UTC+11).
const DAY_ONE = Date.parse("2026-12-14T05:10:00.000Z");
// 7:05 am Tuesday 15 Dec 2026 in Melbourne: after Melbourne midnight.
const DAY_TWO = Date.parse("2026-12-14T20:05:00.000Z");

function project(id: string, title: string, extra: Partial<Project> = {}): Project {
  return { id, clientId: "c1", title, status: "active", createdAt: 1, updatedAt: 1, ...extra };
}

const PROJECTS: Project[] = [
  project("p-deck", "Testerson back deck", { notes: "Client asked about a privacy screen." }),
  project("p-fence", "Example St fence"),
];

function register(): VoiceQuoteRepositoryFake {
  const quotes = new VoiceQuoteRepositoryFake();
  quotes.seed({
    quoteId: "q-deck",
    number: "BTQ-0001",
    projectId: "p-deck",
    status: "finalized",
    taxRate: 0.1,
    lineItems: [
      { description: "Merbau decking 24 m2", quantity: 24, unitPrice: 200 },
      { description: "Labour", quantity: 10, unitPrice: 100 },
    ],
  });
  return quotes;
}

function service(
  store: WorkbenchStore,
  clock: () => number,
  quotes: VoiceQuoteRepositoryFake | null = register(),
  projects: Project[] = PROJECTS,
): WorkbenchService {
  const repository = quotes as unknown as QuoteRepository | null;
  return new WorkbenchService({
    store,
    projects: { list: async () => projects },
    approvedScope: approvedScopeFromQuotes(repository),
    quotes: repository,
    clock,
    timezone: TZ,
  });
}

describe("workbench grammar", () => {
  it("splits the revision sentence into a note, a labour clause and materials", () => {
    assert.deepEqual(
      parseWorkbenchUtterance(
        "Make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.",
      ),
      {
        kind: "work",
        notes: ["Make the screen vertical, last bay only"],
        labour: "allow eight hours at a hundred an hour",
        materialsOpen: true,
        hold: false,
      },
    );
  });

  it("splits without punctuation, as browser speech gives it", () => {
    const intent = parseWorkbenchUtterance(
      "make the screen vertical last bay only and allow eight hours at a hundred an hour and leave materials open",
    );
    assert.ok(intent.kind === "work");
    assert.equal(intent.labour, "allow eight hours at a hundred an hour");
    assert.equal(intent.materialsOpen, true);
    assert.equal(intent.notes.length, 1);
  });

  it("builds the sentence the quote path reads", () => {
    assert.equal(
      quoteLabourSentence("BTQ-0001", "allow eight hours at a hundred an hour", true),
      "on quote BTQ-0001 allow eight hours at a hundred an hour, leave materials open",
    );
  });

  it("leaves corrections, named quotes and other requests to the rest of NOLAN", () => {
    for (const text of [
      "actually make that six. what changed?",
      "on quote 1042 allow eight hours at a hundred an hour",
      "add a task: order bar oil",
      "make a note to call the client",
      "put milk on the shopping list",
      "give me the rundown",
    ]) {
      assert.equal(parseWorkbenchUtterance(text).kind, "none", text);
    }
  });

  it("refuses the whole sentence when part of it isn't understood", () => {
    assert.equal(
      parseWorkbenchUtterance("Allow eight hours at a hundred an hour. Blah blah blah").kind,
      "not-understood",
    );
  });

  it("recognises resume, recall, hold and phone", () => {
    assert.equal(parseWorkbenchUtterance("Where did we get to yesterday?").kind, "resume");
    assert.deepEqual(parseWorkbenchUtterance("What did we settle on for that deck?"), {
      kind: "recall",
      jobPhrase: "deck",
      explicit: true,
    });
    assert.equal(parseWorkbenchUtterance("Show me on my phone.").kind, "show-phone");
    const hold = parseWorkbenchUtterance("Hold off sending.");
    assert.ok(hold.kind === "work" && hold.hold);
  });
});

describe("Melbourne day boundaries", () => {
  it("calls the previous Melbourne date yesterday across midnight", () => {
    assert.equal(relativeDay(DAY_ONE, DAY_TWO, TZ), "yesterday");
    assert.equal(relativeDay(DAY_TWO - 60_000, DAY_TWO, TZ), "earlier today");
    const beforeMidnight = Date.parse("2026-12-14T12:50:00.000Z");
    const afterMidnight = Date.parse("2026-12-14T13:10:00.000Z");
    assert.equal(relativeDay(beforeMidnight, afterMidnight, TZ), "yesterday");
  });
});

describe("NOLAN job workbench: context only, figures in the quote register", () => {
  it("recalls, hands labour to the quote path, remembers, and resumes after a restart", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workbench-"));
    const file = path.join(dir, "jarvis-workbench.json");
    const quotes = register();
    try {
      let now = DAY_ONE;
      const first = service(new JsonWorkbenchStore(file), () => now, quotes);

      // Step 2: contextual recall of the approved scope; the job's quote becomes context.
      const recall = await first.handle("What did we settle on for that deck?");
      assert.ok(recall);
      assert.match(recall.reply, /^Testerson back deck\. Last approved: quote BTQ-0001 revision 1/);
      assert.match(recall.reply, /Job notes, not a commitment/);

      // Step 3: the labour clause is rewritten for the #973 quote path; the note is kept.
      now += 60_000;
      const prepared = await first.prepareUtterance(
        "Make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.",
        ["make the screen vertical last bay only allow eight hours at a hundred an hour"],
      );
      assert.deepEqual(prepared, {
        transcript:
          "on quote BTQ-0001 allow eight hours at a hundred an hour, leave materials open",
        alternatives: ["on quote BTQ-0001 allow eight hours at a hundred an hour"],
      });

      // The quote path saves after "Nolan confirm"; the workbench records the read-back.
      now += 60_000;
      await first.recordQuoteChange(
        "q-deck",
        "Quote BTQ-0001: labour 6 hours at $100 an hour = $600 ex GST, down $200 from $800.",
      );
      now += 60_000;
      const hold = await first.handle("Hold off sending.");
      assert.match(
        hold?.reply ?? "",
        /Holding Testerson back deck's quote BTQ-0001\. Nothing has been sent/,
      );

      // The record holds no figures.
      const saved = JSON.parse(await readFile(file, "utf8"));
      assert.equal(saved.version, 2);
      assert.deepEqual(Object.keys(saved), ["version", "context"]);
      assert.deepEqual(saved.context.activeQuote, { quoteId: "q-deck", number: "BTQ-0001" });

      // Step 6: restart, next Melbourne day.
      now = DAY_TWO;
      const second = service(new JsonWorkbenchStore(file), () => now, quotes);
      const resumed = await second.handle("Where did we get to yesterday?");
      assert.ok(resumed);
      assert.match(
        resumed.reply,
        /^Yesterday, about 4:1\d pm, we were on Testerson back deck, quote BTQ-0001\./,
      );
      assert.match(
        resumed.reply,
        /Last saved: Quote BTQ-0001: labour 6 hours at \$100 an hour = \$600 ex GST/,
      );
      assert.match(
        resumed.reply,
        /Noted, not on the quote yet: Make the screen vertical, last bay only\./,
      );
      assert.match(resumed.reply, /It's on hold and nothing has been sent\./);

      const view = await second.view();
      assert.equal(view.context.activeQuoteNumber, "BTQ-0001");
      assert.ok(view.quote && view.quote !== "unavailable");
      assert.equal(view.quote.labour?.hours, 10); // the register's figure, untouched by the workbench
      assert.equal(view.needsDecision, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("doesn't rewrite labour when no job is in context, and asks which job", async () => {
    const wb = service(new InMemoryWorkbenchStore(), () => DAY_ONE);
    assert.equal(await wb.prepareUtterance("Allow eight hours at a hundred an hour"), null);
    const reply = await wb.handle("Allow eight hours at a hundred an hour");
    assert.match(reply?.reply ?? "", /^Which job is that for\?/);
    assert.equal(await wb.handle("Make the screen vertical"), null);
  });

  it("says when the job has no quote to put labour on", async () => {
    const wb = service(new InMemoryWorkbenchStore(), () => DAY_ONE);
    await wb.handle("What did we settle on for the fence?");
    assert.equal(await wb.prepareUtterance("Allow eight hours at a hundred an hour"), null);
    const reply = await wb.handle("Allow eight hours at a hundred an hour");
    assert.match(reply?.reply ?? "", /no quote for Example St fence yet/);
  });

  it("asks one short question when two jobs fit, then takes the answer", async () => {
    const projects = [project("a", "Testerson deck"), project("b", "Sampleton deck")];
    const wb = service(new InMemoryWorkbenchStore(), () => DAY_ONE, register(), projects);
    const asked = await wb.handle("What did we settle on for the deck?");
    assert.equal(asked?.reply, "2 jobs fit: Testerson deck or Sampleton deck. Which one?");
    const answered = await wb.handle("Sampleton");
    assert.match(answered?.reply ?? "", /^Sampleton deck\. There's no quote on record/);
    assert.equal((await wb.view()).context.activeProjectId, "b");
  });

  it("never guesses a commitment when the quote register is down", async () => {
    const wb = new WorkbenchService({
      store: new InMemoryWorkbenchStore(),
      projects: { list: async () => PROJECTS },
      approvedScope: { forProject: async () => ({ status: "unavailable" }) },
      clock: () => DAY_ONE,
    });
    const reply = await wb.handle("What did we settle on for the deck?");
    assert.match(reply?.reply ?? "", /can't read the quote register/);
    assert.doesNotMatch(reply?.reply ?? "", /\$/);
  });

  it("starts a different job fresh: notes and hold belong to their own job", async () => {
    const wb = service(new InMemoryWorkbenchStore(), () => DAY_ONE);
    await wb.handle("What did we settle on for the deck?");
    await wb.handle("Make the screen vertical, last bay only. Hold off sending.");
    await wb.handle("What did we settle on for the fence?");
    const view = await wb.view();
    assert.deepEqual(view.context.notedChanges, []);
    assert.equal(view.context.held, false);
    assert.equal(view.context.activeQuoteNumber, null);
  });

  it("reads a first-build file: keeps the context, drops its draft figures", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workbench-"));
    const file = path.join(dir, "jarvis-workbench.json");
    try {
      await writeFile(
        file,
        JSON.stringify({
          version: 1,
          context: {
            activeProjectId: "p-deck",
            activeProjectTitle: "Testerson back deck",
            lastActivityAt: DAY_ONE,
          },
          drafts: [
            { id: "d1", projectId: "p-deck", state: { labour: { hours: 6, rateCents: 10_000 } } },
          ],
        }),
      );
      const view = await service(new JsonWorkbenchStore(file), () => DAY_TWO).view();
      assert.equal(view.context.activeProjectTitle, "Testerson back deck");
      assert.equal(view.quote, null);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports an unreadable record and changes nothing", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workbench-"));
    const file = path.join(dir, "jarvis-workbench.json");
    try {
      await writeFile(file, "{not json");
      const wb = service(new JsonWorkbenchStore(file), () => DAY_ONE);
      const reply = await wb.handle("Where did we get to?");
      assert.match(reply?.reply ?? "", /can't be read right now/);
      assert.equal(await readFile(file, "utf8"), "{not json");
      assert.equal(await wb.handle("give me the rundown"), null);
      assert.equal(await wb.prepareUtterance("allow eight hours at a hundred an hour"), null);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
