import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();

type Element = {
  id?: string;
  className: string;
  textContent: string;
  children: Element[];
  classList: {
    add(...names: string[]): void;
    remove(...names: string[]): void;
    toggle(name: string, force?: boolean): void;
    contains(name: string): boolean;
  };
  setAttribute(name: string, value: string): void;
  append(...items: Element[]): void;
  replaceChildren(): void;
};

function makeElement(id?: string): Element {
  const classes = new Set<string>();
  const element: Element = {
    id,
    className: "",
    textContent: "",
    children: [],
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle: (name, force) => {
        const shouldAdd = force ?? !classes.has(name);
        if (shouldAdd) classes.add(name);
        else classes.delete(name);
      },
      contains: (name) => classes.has(name),
    },
    setAttribute: (_name, _value) => {},
    append(...items: Element[]) {
      element.children.push(...items);
    },
    replaceChildren() {
      element.children = [];
    },
  };
  return element;
}

function flattenText(element: Element): string {
  return [element.textContent, ...element.children.map(flattenText)].filter(Boolean).join(" ");
}

function harness() {
  const registry = new Map<string, Element>();
  const byId = (id: string) => {
    const existing = registry.get(id);
    if (existing) return existing;
    const element = makeElement(id);
    registry.set(id, element);
    return element;
  };
  const text = (element: Element, value: unknown) => {
    element.textContent = value == null ? "" : String(value);
  };
  const fillList = (
    element: Element,
    items: unknown[],
    renderer: (item: unknown) => Element,
    message: string,
  ) => {
    element.replaceChildren();
    if (!items.length) {
      const emptyEl = makeElement();
      emptyEl.textContent = message;
      element.append(emptyEl);
      return;
    }
    items.forEach((item) => element.append(renderer(item)));
  };
  const empty = (message: string) => {
    const el = makeElement();
    el.textContent = message;
    return el;
  };
  const documentStub = {
    createElement: (_tag: string) => makeElement(),
  };
  return { registry, byId, text, fillList, empty, documentStub };
}

function extractSource(pattern: RegExp): string {
  const match = widget.match(pattern)?.[1];
  assert.ok(match, `pattern not found: ${pattern}`);
  return match;
}

describe("Live Work HUD runtime wiring", () => {
  function render(liveWork: unknown) {
    const h = harness();
    const source = extractSource(/(const LIVE_WORK_KEYS =[\s\S]*?)\n\s+function render\(\)/);
    const eventSource = [
      extractSource(/(function friendlyTimes\(value\)[^\n]*)/),
      extractSource(
        /(function friendlyActivitySummary\(event\)[^\n]*\n\s+function activityEventRow\(event\)[^\n]*)/,
      ),
    ].join("\n");
    new Function(
      "document",
      "state",
      "byId",
      "text",
      "fillList",
      "empty",
      `${eventSource}; ${source}; renderLiveWork();`,
    )(h.documentStub, { liveWork }, h.byId, h.text, h.fillList, h.empty);
    return h;
  }
  function pipeline(state: string, allowed = false) {
    return {
      status: "ready",
      pipeline: {
        objective: "<script>mission</script>",
        subjectId: "mission-1",
        repository: "owner/repo",
        branch: "work",
        state,
        completionLabel:
          state === "MERGED" ? `MERGED — ΩΣ ${allowed ? "READY" : "NOT READY"}` : state,
        missionInFlight: state !== "COMPLETE",
        subjectVersion: 12,
        orchestrationRunId: "run-1",
        orchestrationNodeId: "node-1",
        fencingToken: 7,
        omegaReadiness: { allowed, failures: allowed ? [] : ["Completion evidence missing"] },
        rail: [
          { state: "IDEA", label: "MISSION", status: "done" },
          {
            state,
            label: state === "COMPLETE" ? "ΩΣ" : state,
            status: state === "COMPLETE" ? "done" : "active",
          },
        ],
        nodes: [{ key: "worker", status: "active", detail: "Worker lease active" }],
        events: [{ summary: "Persisted transition", at: "2026-09-11T00:00:00Z" }],
      },
    };
  }
  it("clears the rail for unavailable and idle responses", () => {
    for (const [value, label] of [
      [null, "OFFLINE"],
      [{ status: "unavailable", reason: "Store unavailable" }, "UNAVAILABLE"],
      [{ status: "ready", pipeline: null }, "IDLE"],
    ] as const) {
      const h = render(value);
      assert.equal(h.byId("livework-state").textContent, label);
      assert.equal(h.byId("livework-pipeline").children.length, 1);
      assert.equal(h.byId("nav-livework-count").textContent, "0");
    }
  });
  it("shows one clear card listing the open missions when live work is ambiguous", () => {
    const h = render({
      status: "unavailable",
      reason: "More than one development mission is still open.",
      openMissions: [
        {
          subjectId: "github-development:o/r:838",
          label: "#838",
          state: "REPAIR_REQUIRED",
          updatedAt: "2026-11-15T00:00:00.000Z",
        },
        {
          subjectId: "github-development:o/r:552",
          label: "#552",
          state: "VERIFYING",
          updatedAt: "2026-09-15T00:00:00.000Z",
        },
      ],
    });
    assert.equal(h.byId("view-livework").classList.contains("lw-quiet"), true);
    assert.equal(h.byId("livework-objective").textContent, "2 development missions are still open");
    assert.equal(
      h.byId("livework-subject").textContent,
      "More than one development mission is still open.",
    );
    const list = h.byId("livework-open-missions");
    assert.equal(list.children.length, 2);
    assert.match(flattenText(list.children[0]!), /#838 Repair required · last moved 15 Nov 2026/);
    assert.match(flattenText(list.children[1]!), /#552 Verifying/);
    assert.match(
      h.byId("livework-close-hint").textContent,
      /npm run mission:close -- 838 552 --reason/,
    );
  });
  it("shows the plain-English readiness lines, not the raw codes, when the server sends them", () => {
    const data = pipeline("MERGED");
    const h = render({
      ...data,
      pipeline: {
        ...data.pipeline,
        omegaReadiness: { allowed: false, failures: ["criterion-missing-passing-proof:issue-1"] },
        readinessSummary: ["No passing proof yet for 1 acceptance criterion (issue-1)."],
      },
    });
    const text = flattenText(h.byId("livework-omega-failures"));
    assert.match(text, /No passing proof yet for 1 acceptance criterion \(issue-1\)\./);
    assert.doesNotMatch(text, /criterion-missing-passing-proof/);
  });
  it("leaves the open-mission list empty and the full pipeline visible while a mission runs", () => {
    const quiet = render({ status: "ready", pipeline: null });
    assert.equal(quiet.byId("view-livework").classList.contains("lw-quiet"), true);
    assert.equal(quiet.byId("livework-open-missions").children.length, 0);
    assert.equal(quiet.byId("livework-objective").textContent, "No mission in flight");
    const h = render(pipeline("BUILDING"));
    assert.equal(h.byId("view-livework").classList.contains("lw-quiet"), false);
    assert.equal(h.byId("livework-open-missions").children.length, 0);
  });
  it("turns raw activity event types and long ids into readable lines", () => {
    const eventSource = [
      extractSource(/(function friendlyTimes\(value\)[^\n]*)/),
      extractSource(/(function friendlyActivitySummary\(event\)[^\n]*)/),
    ].join("\n");
    const friendly = new Function(`${eventSource}; return friendlyActivitySummary;`)() as (
      event: unknown,
    ) => string;
    assert.equal(
      friendly({
        eventType: "totality.reasoning.completed",
        summary: "totality.reasoning.completed event.",
      }),
      "Totality reasoning completed.",
    );
    assert.equal(
      friendly({
        eventType: "tool.action.rejected",
        summary:
          "Tool action outlook-commission-4fdc4270-389b-46a1-b1a1-759167887a33-send rejected: Rejected on the Approvals page..",
      }),
      "Tool action outlook-commission-4fdc4270…-send rejected: Rejected on the Approvals page.",
    );
    assert.equal(
      friendly({
        eventType: "tool.action.proposed",
        summary:
          "Tool action voice-safe-write:v1:d77d6b58ed72f9204cd95decfdef5534bb47dcf88a5cd2f3828ebc9aff28bfe6 proposed (reminders.create).",
      }),
      "Tool action voice-safe-write:v1:d77d6b58… proposed (reminders.create).",
    );
    assert.equal(friendly({ eventType: "x", summary: "Bought milk" }), "Bought milk");
  });
  for (const state of ["BUILDING", "REPAIR_REQUIRED", "INDETERMINATE", "COMPLETE"]) {
    it(`renders the server rail and persisted ${state} state`, () => {
      const data = pipeline(state);
      const h = render(data);
      assert.equal(h.byId("livework-state").textContent, state);
      assert.equal(h.byId("livework-pipeline").children.length, 2);
      assert.equal(
        flattenText(h.byId("livework-pipeline")).includes(state === "COMPLETE" ? "ΩΣ" : state),
        true,
      );
      assert.equal(h.byId("livework-objective").textContent, "<script>mission</script>");
      assert.match(flattenText(h.byId("livework-events")), /Persisted transition/);
      assert.match(h.byId("livework-bindings").textContent, /12.*run-1.*node-1.*7/);
      assert.equal(h.byId("lw-detail-worker").textContent, "Worker lease active");
    });
  }
  for (const allowed of [false, true]) {
    it(`keeps merged ΩΣ readiness ${allowed} distinct from completion`, () => {
      const h = render(pipeline("MERGED", allowed));
      assert.equal(
        h.byId("livework-state").textContent,
        `MERGED — ΩΣ ${allowed ? "READY" : "NOT READY"}`,
      );
      assert.doesNotMatch(flattenText(h.byId("livework-pipeline")), /COMPLETE/);
      assert.equal(h.byId("nav-livework-count").textContent, "1");
      assert.match(
        flattenText(h.byId("livework-omega-failures")),
        allowed ? /No readiness failures/ : /Completion evidence missing/,
      );
    });
  }
});

it("renders one mission mascot without duplicated overlay effects", () => {
  assert.equal((widget.match(/class="mission-mascot"/g) ?? []).length, 1);
});

it("distinguishes the issue card from the current mission in the HUD", () => {
  const node = widget.match(/id="lw-node-issue"[^\n]*/)?.[0];
  assert.ok(node);
  assert.match(node, />Issue<\/span>/);
  assert.match(node, /Not recorded by the mission yet\./);
  assert.doesNotMatch(node, />Mission<|Awaiting mission/);
});
