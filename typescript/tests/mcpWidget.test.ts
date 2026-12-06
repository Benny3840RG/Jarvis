import assert from "node:assert/strict";
import { Script } from "node:vm";
import { describe, it } from "node:test";
import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const widget = bundleHud();

function extractStaticDashboardScript(html: string): string | null {
  const startMarker = "<script>";
  const endMarker = "</script>";
  const start = html.indexOf(startMarker);
  if (start === -1) return null;

  const sourceStart = start + startMarker.length;
  const end = html.indexOf(endMarker, sourceStart);
  if (end === -1) return null;

  return html.slice(sourceStart, end);
}

describe("Jarvis preview widget", () => {
  it("uses the MCP Apps bridge inside the landscape command-centre HUD", () => {
    assert.match(widget, /ui\/initialize/);
    assert.match(widget, /ui\/notifications\/tool-result/);
    assert.match(widget, /tools\/call/);
    assert.match(widget, /JARVIS \/\/ OPERATOR CONSOLE/);
    assert.match(widget, /LANDSCAPE COMMAND CENTRE/);
    assert.match(widget, /class="hud-grid"/);
  });

  it("keeps real Jarvis task, reminder, refresh, and system controls wired", () => {
    assert.match(widget, /show_jarvis_dashboard/);
    assert.match(widget, /create_task/);
    assert.match(widget, /complete_task/);
    assert.match(widget, /create_reminder/);
    assert.match(widget, /status\.layers/);
    assert.match(widget, /Tasks by type/);
    assert.match(widget, /When they’re due/);
  });

  it("wires the real daily operations projection into its own dashboard view", () => {
    assert.match(widget, /data-view="operations"/);
    assert.match(widget, /id="view-operations"/);
    assert.match(widget, /state\.brief/);
    assert.match(widget, /renderOperations/);
    assert.match(widget, /Active projects/);
    assert.match(widget, /Finalised open quote register/);
    assert.doesNotMatch(
      widget,
      /Quotes awaiting|SELECT A PIPELINE QUOTE|Choose a sent quote/i,
    );
    assert.match(widget, /Equipment maintenance/);
    assert.match(widget, /OPERATIONS SNAPSHOT/i);
  });

  it("keeps drafts outside the sent pipeline and preserves cent-precise totals", () => {
    const audSource = widget.match(/const aud = new Intl\.NumberFormat[^;]+;/)?.[0];
    const renderSource = widget.match(
      /(function renderOperations\(\) \{[\s\S]*?\})\n\s+function renderActivity/,
    )?.[1];
    assert.ok(audSource, "AUD formatter was not found");
    assert.ok(renderSource, "operations renderer was not found");

    const elements = new Map<string, { id: string; textContent: string }>();
    const lists = new Map<string, unknown[]>();
    const byId = (id: string) => {
      const existing = elements.get(id);
      if (existing) return existing;
      const element = { id, textContent: "" };
      elements.set(id, element);
      return element;
    };
    const text = (element: { textContent: string }, value: unknown) => {
      element.textContent = value == null ? "" : String(value);
    };
    const fillList = (
      element: { id: string },
      items: unknown[],
      _renderer: (item: unknown) => unknown,
      _message: string,
    ) => lists.set(element.id, items);

    const lifecycleQuote = {
      quoteId: "lifecycle-174",
      clientId: "client-1",
      projectId: "project-1",
      number: "174",
      currentRevision: 2,
      aggregateVersion: 4,
      revisionStatus: "finalized",
      commercialStatus: "open",
      total: 330.35,
      currency: "AUD",
      updatedAt: 3,
    };
    const lifecycleDraft = {
      ...lifecycleQuote,
      quoteId: "lifecycle-175",
      number: "175",
      revisionStatus: "draft",
      total: 120,
    };
    const lifecycleAccepted = {
      ...lifecycleQuote,
      quoteId: "lifecycle-176",
      number: "176",
      commercialStatus: "accepted",
      total: 55.5,
    };
    const state = {
      quotes: [lifecycleQuote, lifecycleDraft, lifecycleAccepted],
      quoteRegisterStatus: "ready",
      brief: {
        generatedAt: "2026-07-30T00:00:00.000Z",
        headline: "Quote truth fixture.",
        reminders: { dueCount: 0, upcomingCount: 0 },
        projects: { activeCount: 0, active: [] },
        quotes: {
          pipelineTotal: 330.35,
          acceptedTotal: 55.5,
          countsByStatus: { draft: 1, sent: 1, accepted: 1, declined: 0 },
          awaitingResponse: [{ number: "174", status: "sent", total: 330.35 }],
          drafts: [{ number: "175", status: "draft", total: 120 }],
        },
        maintenance: { dueCount: 0, dueSoonCount: 0, due: [], dueSoon: [] },
      },
    };
    const run = new Function(
      "state",
      "byId",
      "text",
      "fillList",
      "operationsRow",
      "quotePipelineRow",
      "renderQuoteDetail",
      "empty",
      // Quote follow-up has its own tests (tests/hudQuoteFollowUp.test.ts); none are due here.
      `"use strict"; ${audSource} function quotesToChase() { return 0; } ${renderSource}; renderOperations();`,
    );
    run(
      state,
      byId,
      text,
      fillList,
      () => ({}),
      () => ({}),
      () => {},
      () => ({}),
    );

    assert.deepEqual(lists.get("operations-quote-list"), [lifecycleQuote]);
    assert.equal(elements.get("operations-quote-total")?.textContent, "$330.35");
    assert.equal(elements.get("brief-accepted-total")?.textContent, "$55.50");
    assert.equal(elements.get("brief-draft-count")?.textContent, "1");

    state.quoteRegisterStatus = "unavailable";
    state.quotes = [];
    run(
      state,
      byId,
      text,
      fillList,
      () => ({}),
      () => ({}),
      () => {},
      () => ({}),
    );

    assert.equal(elements.get("brief-quote-count")?.textContent, "—");
    assert.equal(elements.get("brief-draft-count")?.textContent, "—");
    assert.equal(elements.get("brief-accepted-total")?.textContent, "—");
    assert.equal(elements.get("operations-quote-total")?.textContent, "UNAVAILABLE");
  });

  it("renders open enquiries and unpaid invoices in the operations snapshot", () => {
    assert.match(widget, /Open enquiries/);
    assert.match(widget, /Unpaid invoices/);
    assert.match(widget, /Owed to you/);

    const audSource = widget.match(/const aud = new Intl\.NumberFormat[^;]+;/)?.[0];
    const renderSource = widget.match(
      /(function renderOperations\(\) \{[\s\S]*?\})\n\s+function renderActivity/,
    )?.[1];
    assert.ok(audSource, "AUD formatter was not found");
    assert.ok(renderSource, "operations renderer was not found");

    const elements = new Map<string, { id: string; textContent: string }>();
    const lists = new Map<string, unknown[]>();
    const byId = (id: string) => {
      const existing = elements.get(id);
      if (existing) return existing;
      const element = { id, textContent: "" };
      elements.set(id, element);
      return element;
    };
    const text = (element: { textContent: string }, value: unknown) => {
      element.textContent = value == null ? "" : String(value);
    };
    const fillList = (
      element: { id: string },
      items: unknown[],
      _renderer: (item: unknown) => unknown,
      _message: string,
    ) => lists.set(element.id, items);

    const emergency = {
      id: "enq-1",
      requestedWork: "Storm-damaged tree on the roof",
      urgency: "emergency",
      source: "phone",
      status: "open",
    };
    const standard = {
      id: "enq-2",
      requestedWork: "Quarterly lawn maintenance",
      urgency: "standard",
      source: "website",
      status: "open",
    };
    const unpaidInvoice = {
      id: "inv-2",
      number: "INV-2",
      clientId: "client-1",
      status: "issued",
      balanceDue: 650,
    };
    const errand = {
      id: "err-1",
      title: "Silicone x2 for the deck job",
      status: "open",
      location: { label: "Bunnings Frankston" },
    };
    const state = {
      quotes: [],
      quoteRegisterStatus: "ready",
      brief: {
        generatedAt: "2026-07-30T00:00:00.000Z",
        headline: "Enquiries and invoices fixture.",
        reminders: { dueCount: 0, upcomingCount: 0 },
        projects: { activeCount: 0, active: [] },
        quotes: {
          pipelineTotal: 0,
          acceptedTotal: 0,
          countsByStatus: { draft: 0, sent: 0, accepted: 0, declined: 0 },
          awaitingResponse: [],
          drafts: [],
        },
        maintenance: { dueCount: 0, dueSoonCount: 0, due: [], dueSoon: [] },
        enquiries: {
          openCount: 2,
          countsByUrgency: { standard: 1, urgent: 0, emergency: 1 },
          open: [emergency, standard],
        },
        invoices: {
          draftCount: 1,
          unpaidCount: 1,
          unpaidTotal: 650,
          unpaid: [unpaidInvoice],
        },
        errands: {
          openCount: 1,
          locationCount: 1,
          open: [errand],
        },
      },
    };
    const run = new Function(
      "state",
      "byId",
      "text",
      "fillList",
      "operationsRow",
      "quotePipelineRow",
      "renderQuoteDetail",
      "empty",
      // Quote follow-up has its own tests (tests/hudQuoteFollowUp.test.ts); none are due here.
      `"use strict"; ${audSource} function quotesToChase() { return 0; } ${renderSource}; renderOperations();`,
    );
    run(
      state,
      byId,
      text,
      fillList,
      () => ({}),
      () => ({}),
      () => {},
      () => ({}),
    );

    assert.equal(elements.get("brief-enquiry-count")?.textContent, "2");
    assert.equal(elements.get("brief-unpaid-total")?.textContent, "$650.00");
    assert.equal(elements.get("operations-enquiry-count")?.textContent, "2 OPEN");
    assert.equal(elements.get("operations-invoice-count")?.textContent, "1 UNPAID");
    assert.deepEqual(lists.get("operations-enquiry-list"), [emergency, standard]);
    assert.deepEqual(lists.get("operations-invoice-list"), [unpaidInvoice]);
    assert.equal(elements.get("brief-errand-count")?.textContent, "1");
    assert.equal(elements.get("operations-errand-count")?.textContent, "1 TO RUN");
    assert.deepEqual(lists.get("operations-errand-list"), [errand]);
    // The nav badge counts enquiries, unpaid invoices and open errands as items needing attention.
    assert.equal(elements.get("nav-operations-count")?.textContent, "4");
  });

  it("renders booked jobs in the scheduled-jobs panel", () => {
    assert.match(widget, /Scheduled jobs/);
    assert.match(widget, /Booked today/);
    assert.match(widget, /id="operations-scheduled-list"/);

    const renderSource = widget.match(
      /(function renderOperations\(\) \{[\s\S]*?\})\n\s+function renderActivity/,
    )?.[1];
    const audSource = widget.match(/const aud = new Intl\.NumberFormat[^;]+;/)?.[0];
    assert.ok(renderSource, "operations renderer was not found");
    assert.ok(audSource, "AUD formatter was not found");

    const elements = new Map<string, { id: string; textContent: string }>();
    const lists = new Map<string, unknown[]>();
    const byId = (id: string) => {
      const existing = elements.get(id);
      if (existing) return existing;
      const element = { id, textContent: "" };
      elements.set(id, element);
      return element;
    };
    const text = (element: { textContent: string }, value: unknown) => {
      element.textContent = value == null ? "" : String(value);
    };
    const fillList = (
      element: { id: string },
      items: unknown[],
      _renderer: (item: unknown) => unknown,
      _message: string,
    ) => lists.set(element.id, items);

    const overdueJob = { id: "p-overdue", title: "Stump grind", status: "active" };
    const todayJob = { id: "p-today", title: "Deck rebuild", status: "active" };
    const weekJob = { id: "p-week", title: "Fence line", status: "quoted" };
    const state = {
      quotes: [],
      quoteRegisterStatus: "ready",
      brief: {
        generatedAt: "2026-07-30T00:00:00.000Z",
        headline: "Scheduled jobs fixture.",
        reminders: { dueCount: 0, upcomingCount: 0 },
        projects: { activeCount: 0, active: [] },
        quotes: {
          pipelineTotal: 0,
          acceptedTotal: 0,
          countsByStatus: { draft: 0, sent: 0, accepted: 0, declined: 0 },
          awaitingResponse: [],
          drafts: [],
        },
        maintenance: { dueCount: 0, dueSoonCount: 0, due: [], dueSoon: [] },
        scheduled: {
          overdueCount: 1,
          todayCount: 1,
          thisWeekCount: 1,
          unscheduledCount: 2,
          overdue: [overdueJob],
          today: [todayJob],
          thisWeek: [weekJob],
          unscheduled: [],
        },
      },
    };
    const run = new Function(
      "state",
      "byId",
      "text",
      "fillList",
      "operationsRow",
      "quotePipelineRow",
      "renderQuoteDetail",
      "empty",
      // Quote follow-up has its own tests (tests/hudQuoteFollowUp.test.ts); none are due here.
      `"use strict"; ${audSource} function quotesToChase() { return 0; } ${renderSource}; renderOperations();`,
    );
    run(
      state,
      byId,
      text,
      fillList,
      () => ({}),
      () => ({}),
      () => {},
      () => ({}),
    );

    assert.equal(elements.get("brief-scheduled-today")?.textContent, "1");
    assert.equal(
      elements.get("operations-scheduled-count")?.textContent,
      "1 OVERDUE · 1 TODAY · 1 THIS WEEK",
    );
    // Overdue jobs lead, then today's, then later this week, each tagged with when they fall.
    assert.deepEqual(lists.get("operations-scheduled-list"), [
      { ...overdueJob, whenLabel: "OVERDUE" },
      { ...todayJob, whenLabel: "TODAY" },
      { ...weekJob, whenLabel: "THIS WEEK" },
    ]);
  });

  it("counts booked jobs in the operations nav badge, deduped against active projects", () => {
    const renderSource = widget.match(
      /(function renderOperations\(\) \{[\s\S]*?\})\n\s+function renderActivity/,
    )?.[1];
    const audSource = widget.match(/const aud = new Intl\.NumberFormat[^;]+;/)?.[0];
    assert.ok(renderSource, "operations renderer was not found");
    assert.ok(audSource, "AUD formatter was not found");

    const elements = new Map<string, { id: string; textContent: string }>();
    const byId = (id: string) => {
      const existing = elements.get(id);
      if (existing) return existing;
      const element = { id, textContent: "" };
      elements.set(id, element);
      return element;
    };
    const text = (element: { textContent: string }, value: unknown) => {
      element.textContent = value == null ? "" : String(value);
    };
    const fillList = () => {};

    // p1 is active AND booked for today; p2 is a non-active job booked overdue.
    const p1 = { id: "p1", title: "Deck rebuild", status: "active" };
    const p2 = { id: "p2", title: "Stump grind", status: "quoted" };
    const state = {
      quotes: [],
      quoteRegisterStatus: "ready",
      brief: {
        generatedAt: "2026-07-30T00:00:00.000Z",
        headline: "Nav badge dedup fixture.",
        reminders: { dueCount: 0, upcomingCount: 0 },
        projects: { activeCount: 1, active: [p1] },
        quotes: {
          pipelineTotal: 0,
          acceptedTotal: 0,
          countsByStatus: { draft: 0, sent: 0, accepted: 0, declined: 0 },
          awaitingResponse: [],
          drafts: [],
        },
        maintenance: { dueCount: 0, dueSoonCount: 0, due: [], dueSoon: [] },
        scheduled: {
          overdueCount: 1,
          todayCount: 1,
          thisWeekCount: 0,
          unscheduledCount: 0,
          overdue: [p2],
          today: [p1],
          thisWeek: [],
          unscheduled: [],
        },
      },
    };
    const run = new Function(
      "state",
      "byId",
      "text",
      "fillList",
      "operationsRow",
      "quotePipelineRow",
      "renderQuoteDetail",
      "empty",
      // Quote follow-up has its own tests (tests/hudQuoteFollowUp.test.ts); none are due here.
      `"use strict"; ${audSource} function quotesToChase() { return 0; } ${renderSource}; renderOperations();`,
    );
    run(
      state,
      byId,
      text,
      fillList,
      () => ({}),
      () => ({}),
      () => {},
      () => ({}),
    );

    // p1 is both active and booked-today but counts once; p2 (booked, non-active) adds one.
    assert.equal(elements.get("nav-operations-count")?.textContent, "2");
  });

  it("opens a register quote in the read-only inspector", async () => {
    const openSource = widget.match(
      /(async function openQuote\(summary\) \{[\s\S]*?\})\n\s+function renderQuoteDetail/,
    )?.[1];
    const renderSource = widget.match(
      /(function renderQuoteDetail\(\) \{[\s\S]*?\})\n\s+function renderOperations/,
    )?.[1];
    assert.ok(openSource, "quote selection handler was not found");
    assert.ok(renderSource, "quote detail renderer was not found");
    assert.match(widget, /LOADING QUOTE/);
    assert.match(widget, /QUOTE NOT FOUND/);
    assert.match(widget, /RETRY/);

    const SNAPSHOT = {
      aggregate: {
        quoteId: "quote / 174",
        ownerId: "owner-1",
        clientId: "client-1",
        projectId: "project-1",
        number: "174",
        currentRevision: 2,
        currentRevisionId: "revision-2",
        aggregateVersion: 4,
        commercialStatus: "open",
        createdAt: 10,
        updatedAt: 20,
      },
      revision: {
        revisionId: "revision-2",
        ownerId: "owner-1",
        quoteId: "quote / 174",
        revision: 2,
        revisionVersion: 3,
        status: "finalized",
        lineItems: [
          { description: "Garden preparation", quantity: 1, unitPrice: 1200.25 },
          { description: "PebbleLock installation", quantity: 1, unitPrice: 2000.25 },
        ],
        subtotal: 3200.5,
        tax: 0,
        total: 3200.5,
        currency: "AUD",
        validUntil: "2026-08-30",
        notes: "Read-only inspection fixture.",
        termsIncluded: true,
        createdAt: 10,
        updatedAt: 20,
      },
    };
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const state: Record<string, unknown> = {
      selectedQuoteSummary: null,
      selectedQuote: null,
      quoteDetailState: "empty",
      quoteRequestGeneration: 0,
    };
    let renders = 0;
    const callTool = async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { quote: SNAPSHOT };
    };
    const openQuote = new Function(
      "state",
      "callTool",
      "renderQuoteDetail",
      `"use strict"; ${openSource}; return openQuote;`,
    )(state, callTool, () => {
      renders += 1;
    }) as (summary: { id?: string; quoteId: string; number: string }) => Promise<void>;

    await openQuote({
      id: "legacy-quote-174",
      quoteId: "quote / 174",
      number: "174",
    });

    assert.deepEqual(calls, [
      { name: "get_quote", args: { quoteId: "quote / 174" } },
    ]);
    assert.equal(state.quoteDetailState, "ready");
    assert.deepEqual(state.selectedQuote, SNAPSHOT);
    assert.equal(renders, 2);

    const elements = new Map<string, { id: string; textContent: string; hidden: boolean }>();
    const lists = new Map<string, unknown[]>();
    const byId = (id: string) => {
      const existing = elements.get(id);
      if (existing) return existing;
      const element = { id, textContent: "", hidden: false };
      elements.set(id, element);
      return element;
    };
    const text = (element: { textContent: string }, value: unknown) => {
      element.textContent = value == null ? "" : String(value);
    };
    const fillList = (
      element: { id: string },
      items: unknown[],
      _renderer: (item: unknown) => unknown,
      _message: string,
    ) => lists.set(element.id, items);
    const renderQuoteDetail = new Function(
      "state",
      "byId",
      "text",
      "fillList",
      "operationsRow",
      "empty",
      "aud",
      // "Mark as sent" has its own tests (tests/hudQuoteMarkSent.test.ts).
      `"use strict"; function renderQuoteSend() {} ${renderSource}; renderQuoteDetail();`,
    );
    renderQuoteDetail(state, byId, text, fillList, () => ({}), () => ({}), {
      format: (value: number) =>
        new Intl.NumberFormat("en-AU", {
          style: "currency",
          currency: "AUD",
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(value),
    });

    assert.equal(elements.get("quote-detail-total")?.textContent, "$3,200.50");
    assert.equal(elements.get("quote-detail-number")?.textContent, "#174");
    assert.deepEqual(lists.get("quote-detail-items"), SNAPSHOT.revision.lineItems);
  });

  it("keeps the newest same-quote inspection result", async () => {
    const openSource = widget.match(
      /(async function openQuote\(summary\) \{[\s\S]*?\})\n\s+function renderQuoteDetail/,
    )?.[1];
    assert.ok(openSource, "quote selection handler was not found");

    type Resolver = (value: unknown) => void;
    const resolvers: Resolver[] = [];
    const state: Record<string, unknown> = {
      selectedQuoteSummary: null,
      selectedQuote: null,
      quoteDetailState: "empty",
      quoteRequestGeneration: 0,
    };
    const callTool = () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      });
    const openQuote = new Function(
      "state",
      "callTool",
      "renderQuoteDetail",
      `"use strict"; ${openSource}; return openQuote;`,
    )(state, callTool, () => {}) as (summary: {
      quoteId: string;
      number: string;
    }) => Promise<void>;

    const summary = { quoteId: "lifecycle-174", number: "174" };
    const first = openQuote(summary);
    const second = openQuote(summary);
    const newest = {
      aggregate: { quoteId: summary.quoteId, number: "174" },
      revision: { revision: 2, lineItems: [], total: 200 },
    };
    const stale = {
      aggregate: { quoteId: summary.quoteId, number: "174" },
      revision: { revision: 1, lineItems: [], total: 100 },
    };

    resolvers[1]?.({ quote: newest });
    await second;
    resolvers[0]?.({ quote: stale });
    await first;

    assert.deepEqual(state.selectedQuote, newest);
    assert.equal(state.quoteDetailState, "ready");
  });

  it("ships syntactically valid embedded dashboard JavaScript", () => {
    const source = extractStaticDashboardScript(widget);
    assert.ok(source, "dashboard script was not found");
    assert.doesNotThrow(() => new Script(source));
  });

  it("uses the warm instrument HUD treatment while retaining Beez Treez branding", () => {
    assert.doesNotMatch(widget, /#b933ff|#39ff88|#ff2fbf|#39e6ff/i);
    assert.match(widget, /#c47b4a/i);
    assert.match(widget, /#d7a15f/i);
    assert.match(widget, /#ff7a18/i);
    assert.match(widget, /--brand-gradient/);
    assert.match(widget, /Beez Treez/);
  });

  it("does not pretend unsupported telemetry exists", () => {
    assert.doesNotMatch(widget, /\bGPU\b|token usage|API latency/i);
    // CPU is real since 2 Dec 2026: it is only ever the host reading from the snapshot.
    const cpuMentions = widget.match(/[^\n]{0,80}\bCPU\b[^\n]{0,40}/g) ?? [];
    assert.ok(cpuMentions.length > 0);
    for (const mention of cpuMentions) {
      assert.match(mention, /host\.cpu\.percent \+ "% CPU"|CPU load on the host/, mention);
    }
  });

  it("does not contain Jarvis or OpenAI credential names", () => {
    assert.doesNotMatch(widget, /JARVIS_SERVICE_TOKEN/);
    assert.doesNotMatch(widget, /OPENAI_API_KEY/);
    assert.doesNotMatch(widget, /CONVEX_DEPLOY_KEY/);
  });
});
