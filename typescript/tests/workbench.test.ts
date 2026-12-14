import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { Project } from "../src/projects/project.js";
import type { ApprovedScope, ApprovedScopeSource } from "../src/workbench/approvedScope.js";
import { applyDraftEdits, newJobDraft } from "../src/workbench/jobDraft.js";
import { parseSpokenNumber } from "../src/workbench/spokenNumber.js";
import { parseWorkbenchUtterance } from "../src/workbench/workbenchGrammar.js";
import { relativeDay, WorkbenchService } from "../src/workbench/workbenchService.js";
import {
  InMemoryWorkbenchStore,
  JsonWorkbenchStore,
  type WorkbenchStore,
} from "../src/workbench/workbenchStore.js";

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
  project("p-old", "Sample shed", { status: "done" }),
];

const APPROVED: ApprovedScope = {
  status: "found",
  quote: {
    quoteId: "q1",
    number: "BTQ-0001",
    revision: 2,
    lineDescriptions: ["Merbau decking 24 m2", "Privacy screen, horizontal slats"],
    subtotalCents: 480_000,
    totalCents: 528_000,
    taxRate: 0.1,
    commercialStatus: "open",
  },
};

function scopeSource(result: ApprovedScope = APPROVED): ApprovedScopeSource {
  return { forProject: async (id) => (id === "p-deck" ? result : { status: "none" }) };
}

function service(
  store: WorkbenchStore,
  clock: () => number,
  overrides: Partial<ConstructorParameters<typeof WorkbenchService>[0]> = {},
): WorkbenchService {
  let n = 0;
  return new WorkbenchService({
    store,
    projects: { list: async () => PROJECTS },
    approvedScope: scopeSource(),
    clock,
    timezone: TZ,
    newId: () => `draft-${++n}`,
    ...overrides,
  });
}

describe("spoken numbers", () => {
  it("reads the figures a tradie says", () => {
    assert.equal(parseSpokenNumber("eight"), 8);
    assert.equal(parseSpokenNumber("six"), 6);
    assert.equal(parseSpokenNumber("a hundred"), 100);
    assert.equal(parseSpokenNumber("one hundred and twenty"), 120);
    assert.equal(parseSpokenNumber("six and a half"), 6.5);
    assert.equal(parseSpokenNumber("$1,250"), 1250);
    assert.equal(parseSpokenNumber("seven point five"), undefined);
    assert.equal(parseSpokenNumber("a"), undefined);
    assert.equal(parseSpokenNumber("six seven"), undefined);
  });
});

describe("workbench grammar", () => {
  it("splits the revision utterance into three edits", () => {
    const intent = parseWorkbenchUtterance(
      "Make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.",
    );
    assert.equal(intent.kind, "edit");
    assert.ok(intent.kind === "edit");
    assert.deepEqual(intent.edits, [
      { kind: "scope", text: "Make the screen vertical, last bay only" },
      { kind: "labour", hours: 8, rateCents: 10_000 },
      { kind: "materials-pending" },
    ]);
  });

  it("splits without punctuation, as browser speech gives it", () => {
    const intent = parseWorkbenchUtterance(
      "make the screen vertical last bay only and allow eight hours at a hundred an hour and leave materials open",
    );
    assert.ok(intent.kind === "edit");
    assert.equal(intent.edits.length, 3);
  });

  it("reads a correction and a request for the change", () => {
    const intent = parseWorkbenchUtterance("Actually make that six. What changed?");
    assert.ok(intent.kind === "edit");
    assert.deepEqual(intent.edits, [{ kind: "correct-last", value: 6 }]);
    assert.equal(intent.reportChange, true);
  });

  it("refuses the whole utterance when a figure isn't understood", () => {
    const intent = parseWorkbenchUtterance(
      "Allow eight hours at a hundred an hour. Blah blah blah",
    );
    assert.equal(intent.kind, "not-understood");
  });

  it("leaves other NOLAN requests alone", () => {
    for (const text of [
      "add a task: order bar oil",
      "make a note to call the client",
      "put milk on the shopping list",
      "give me the rundown",
      "what's the weather",
    ]) {
      assert.equal(parseWorkbenchUtterance(text).kind, "none", text);
    }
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
    assert.ok(hold.kind === "edit");
    assert.deepEqual(hold.edits, [{ kind: "hold" }]);
  });
});

describe("job draft arithmetic", () => {
  it("is all-or-nothing and keeps versions", () => {
    const draft = newJobDraft({ id: "d", projectId: "p", projectTitle: "X", base: null, now: 1 });
    assert.throws(() => applyDraftEdits(draft, [{ kind: "labour", hours: 8 }], 2));
    const v1 = applyDraftEdits(draft, [{ kind: "labour", hours: 8, rateCents: 10_000 }], 2);
    assert.throws(() => applyDraftEdits(v1, [{ kind: "correct-last", value: 0 }], 3));
    const v2 = applyDraftEdits(v1, [{ kind: "correct-last", value: 6 }], 3);
    assert.equal(v2.version, 2);
    assert.equal(v2.history.length, 2);
    assert.equal(v2.history[0].state.labour?.hours, 8);
    assert.equal(v2.state.labour?.hours, 6);
  });

  it("uses the business default rate only when set", () => {
    const draft = newJobDraft({ id: "d", projectId: "p", projectTitle: "X", base: null, now: 1 });
    const v1 = applyDraftEdits(draft, [{ kind: "labour", hours: 2 }], 2, 9_500);
    assert.equal(v1.state.labour?.rateSource, "business-default");
    assert.equal(v1.state.labour?.rateCents, 9_500);
  });
});

describe("Melbourne day boundaries", () => {
  it("calls the previous Melbourne date yesterday across midnight", () => {
    assert.equal(relativeDay(DAY_ONE, DAY_TWO, TZ), "yesterday");
    assert.equal(relativeDay(DAY_TWO - 60_000, DAY_TWO, TZ), "earlier today");
    // 11:50 pm and 12:10 am Melbourne are different days even 20 minutes apart.
    const beforeMidnight = Date.parse("2026-12-14T12:50:00.000Z");
    const afterMidnight = Date.parse("2026-12-14T13:10:00.000Z");
    assert.equal(relativeDay(beforeMidnight, afterMidnight, TZ), "yesterday");
  });
});

describe("NOLAN job workbench — acceptance scenario steps 2 to 6", () => {
  it("recalls, drafts, corrects, holds and resumes after a restart", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workbench-"));
    const file = path.join(dir, "jarvis-workbench.json");
    try {
      let now = DAY_ONE;
      const first = service(new JsonWorkbenchStore(file), () => now);

      // Step 2: contextual recall of the approved scope.
      const recall = await first.handle("What did we settle on for that deck?");
      assert.ok(recall);
      assert.match(recall.reply, /Testerson back deck/);
      assert.match(recall.reply, /quote BTQ-0001 revision 2, \$4,800 ex GST, \$5,280 with GST/);
      assert.match(recall.reply, /Job notes, not a commitment/);

      // Step 3: a revision, preserving the approved quote.
      now += 60_000;
      const revise = await first.handle(
        "Make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.",
      );
      assert.ok(revise);
      assert.match(revise.reply, /Labour 8 hours at \$100 an hour, \$800\./);
      assert.match(revise.reply, /Materials still open, so there's no total yet\./);
      assert.match(revise.reply, /ex GST, as on the approved quote/);
      assert.match(revise.reply, /Quote BTQ-0001 is unchanged\./);
      assert.doesNotMatch(revise.reply, /final quote is|your quote is/i);

      // Step 4: correction, "six" means hours.
      now += 60_000;
      const corrected = await first.handle("Actually make that six. What changed?");
      assert.ok(corrected);
      assert.match(corrected.reply, /Labour is now \$600, down \$200/);
      assert.match(corrected.reply, /Kept: Make the screen vertical, last bay only\./);

      // Step 5: phone and hold.
      now += 60_000;
      const phone = await first.handle("Show me on my phone.");
      assert.match(phone?.reply ?? "", /Job draft/);
      const view = await first.view();
      assert.equal(view.draft?.labour?.amountCents, 60_000);
      assert.equal(view.draft?.sendable, false);
      assert.deepEqual(view.draft?.scopeChanges, ["Make the screen vertical, last bay only"]);
      now += 60_000;
      const hold = await first.handle("Hold off sending.");
      assert.match(hold?.reply ?? "", /Nothing has been sent/);

      // Step 6: restart (a new service over the same file), next Melbourne day.
      now = DAY_TWO;
      const second = service(new JsonWorkbenchStore(file), () => now);
      const resumed = await second.handle("Where did we get to yesterday?");
      assert.ok(resumed);
      assert.match(resumed.reply, /^Yesterday, about 4:1\d pm, we were on Testerson back deck\./);
      assert.match(resumed.reply, /version 3/);
      assert.match(resumed.reply, /Labour 6 hours, \$600/);
      assert.match(resumed.reply, /Still to decide: materials and your approval/);
      assert.match(resumed.reply, /on hold and nothing has been sent/);

      // The record holds every version; the approved quote was only referenced.
      const saved = JSON.parse(await readFile(file, "utf8"));
      assert.equal(saved.drafts.length, 1);
      assert.equal(saved.drafts[0].history.length, 3);
      assert.equal(saved.drafts[0].base.number, "BTQ-0001");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("asks one short question when two jobs fit, then takes the answer", async () => {
    const store = new InMemoryWorkbenchStore();
    const projects = [project("a", "Testerson deck"), project("b", "Sampleton deck")];
    const wb = service(store, () => DAY_ONE, { projects: { list: async () => projects } });
    const asked = await wb.handle("What did we settle on for the deck?");
    assert.equal(asked?.reply, "2 jobs fit: Testerson deck or Sampleton deck. Which one?");
    const answered = await wb.handle("Sampleton");
    assert.match(answered?.reply ?? "", /^Sampleton deck\. There's no approved quote/);
    assert.equal((await wb.view()).context.activeProjectId, "b");
  });

  it("never guesses a commitment when the quote register is down", async () => {
    const wb = service(new InMemoryWorkbenchStore(), () => DAY_ONE, {
      approvedScope: { forProject: async () => ({ status: "unavailable" }) },
    });
    const reply = await wb.handle("What did we settle on for the deck?");
    assert.match(reply?.reply ?? "", /can't read the quote register/);
    assert.doesNotMatch(reply?.reply ?? "", /\$/);
  });

  it("does not claim free-text changes with no job in context", async () => {
    const wb = service(new InMemoryWorkbenchStore(), () => DAY_ONE);
    assert.equal(await wb.handle("Make the screen vertical"), null);
    const figures = await wb.handle("Allow eight hours at a hundred an hour");
    assert.equal(figures?.reply, "Which job is that for? Nothing changed.");
  });

  it("asks for a rate rather than inventing one", async () => {
    const wb = service(new InMemoryWorkbenchStore(), () => DAY_ONE, {
      defaultLabourRateCents: async () => 0,
    });
    await wb.handle("What did we settle on for the fence?");
    const reply = await wb.handle("Allow eight hours");
    assert.equal(reply?.reply, "I need an hourly rate for that labour. Nothing changed.");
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
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("uncertain recognition", () => {
  it("confirms a figure heard two ways and changes nothing", async () => {
    const store = new InMemoryWorkbenchStore();
    const wb = service(store, () => DAY_ONE);
    await wb.handle("What did we settle on for the deck?");
    await wb.handle("Allow eight hours at a hundred an hour");
    const asked = await wb.handle("Actually make that six", ["Actually make that sixty"]);
    assert.match(asked?.reply ?? "", /heard that two ways.*Nothing changed/);
    assert.equal((await wb.view()).draft?.labour?.hours, 8);
    // Alternatives that agree on the figure don't block it.
    const ok = await wb.handle("Actually make that six", ["actually make that 6"]);
    assert.match(ok?.reply ?? "", /\$600, down \$200/);
  });
});
