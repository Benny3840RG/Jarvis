import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCreateQuoteRevision } from "../src/http/quoteRequest.js";
import { bundleHud } from "../src/mcp/hud/bundle.mjs";
import { computeQuoteTotals } from "../src/quotes/quoteLifecycle.js";

const widget = bundleHud();
const helpers = widget.match(
  /(const QUOTE_FORM_GST_RATE[\s\S]*?function quoteFormProblem\(status, type, detail\) \{[\s\S]*?\n {8}\})/,
)?.[1];

type Line = { description: string; quantity: string; unitPrice: string };
type FormInput = {
  clientId: string;
  number: string;
  lines: Line[];
  gst: boolean;
  validUntil: string;
  notes: string;
  termsIncluded: boolean;
};
type Api = {
  QUOTE_FORM_GST_RATE: number;
  quoteFormNumber(text: string): number | null;
  quoteFormTotals(
    lines: { quantity: number; unitPrice: number }[],
    taxRate: number,
  ): { subtotal: number; tax: number; total: number };
  quoteFormMoney(value: number): string;
  quoteFormRequest(
    input: FormInput,
  ): { ok: true; body: Record<string, unknown> } | { ok: false; problem: string };
  quoteFormLinesFromScope(draft: unknown): Line[];
  quoteFormProblem(status: number, type: string, detail: string): string;
};

function load(): Api {
  assert.ok(helpers, "create-quote helpers not found in the bundled HUD");
  return new Function(
    `${helpers}\nreturn { QUOTE_FORM_GST_RATE, quoteFormNumber, quoteFormTotals, quoteFormMoney, quoteFormRequest, quoteFormLinesFromScope, quoteFormProblem };`,
  )() as Api;
}

function form(overrides: Partial<FormInput> = {}): FormInput {
  return {
    clientId: "client-1",
    number: "BT-2026-1207-A",
    lines: [
      { description: "Supply and lay pavers", quantity: "52.9", unitPrice: "120" },
      { description: "Excavate and remove spoil", quantity: "1", unitPrice: "$1,450.50" },
    ],
    gst: true,
    validUntil: "",
    notes: "",
    termsIncluded: true,
    ...overrides,
  };
}

describe("HUD create-quote form", () => {
  it("adds GST at 10%", () => {
    assert.equal(load().QUOTE_FORM_GST_RATE, 0.1);
  });

  it("reads quantities and prices as typed on a phone, and refuses anything else", () => {
    const api = load();
    assert.equal(api.quoteFormNumber("52.9"), 52.9);
    assert.equal(api.quoteFormNumber(" $1,450.50 "), 1450.5);
    assert.equal(api.quoteFormNumber("0"), 0);
    assert.equal(api.quoteFormNumber(".5"), 0.5);
    for (const bad of ["", "  ", "-5", "1e3", "12abc", "1.2.3", "NaN", "Infinity"]) {
      assert.equal(api.quoteFormNumber(bad), null, bad);
    }
  });

  it("works out totals to the cent exactly as Jarvis does", () => {
    const api = load();
    const cases: [{ quantity: number; unitPrice: number }[], number][] = [
      [[{ quantity: 52.9, unitPrice: 120 }], 0.1],
      [
        [
          { quantity: 30.7, unitPrice: 118.35 },
          { quantity: 1, unitPrice: 1450.5 },
        ],
        0.1,
      ],
      [[{ quantity: 3, unitPrice: 0.333 }], 0.1],
      [[{ quantity: 2.5, unitPrice: 19.99 }], 0],
      [[{ quantity: 1.005, unitPrice: 1 }], 0.1],
    ];
    for (const [lines, rate] of cases) {
      assert.deepEqual(
        api.quoteFormTotals(lines, rate),
        computeQuoteTotals(
          lines.map((line) => ({ description: "x", ...line })),
          rate,
        ),
      );
    }
  });

  it("formats money in Australian dollars", () => {
    assert.equal(load().quoteFormMoney(12345.5), "$12,345.50");
  });

  it("builds a request Jarvis's own quote parser accepts", () => {
    const result = load().quoteFormRequest(
      form({ validUntil: "2027-01-07", notes: "  Charcoal pavers  " }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const parsed = parseCreateQuoteRevision(result.body);
    assert.deepEqual(parsed.lineItems, [
      { description: "Supply and lay pavers", quantity: 52.9, unitPrice: 120 },
      { description: "Excavate and remove spoil", quantity: 1, unitPrice: 1450.5 },
    ]);
    assert.equal(parsed.taxRate, 0.1);
    assert.equal(parsed.termsIncluded, true);
    assert.equal(parsed.validUntil, "2027-01-07");
    assert.equal(parsed.notes, "Charcoal pavers");
  });

  it("leaves out GST, valid-until and notes when not given", () => {
    const result = load().quoteFormRequest(form({ gst: false }));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(Object.keys(result.body).sort(), [
      "clientId",
      "lineItems",
      "number",
      "termsIncluded",
    ]);
  });

  it("ignores empty lines but never guesses a missing quantity or price", () => {
    const api = load();
    const blank = { description: "", quantity: "", unitPrice: "" };
    const withBlank = api.quoteFormRequest(form({ lines: [...form().lines, blank] }));
    assert.equal(withBlank.ok, true);
    const cases: [Partial<FormInput>, RegExp][] = [
      [{ clientId: "" }, /client/i],
      [{ number: "  " }, /quote number/i],
      [{ lines: [blank] }, /at least one line/i],
      [{ lines: [{ description: "Pavers", quantity: "", unitPrice: "120" }] }, /line 1.*quantity/i],
      [{ lines: [{ description: "Pavers", quantity: "10", unitPrice: "abc" }] }, /line 1.*price/i],
      [{ lines: [{ description: "", quantity: "10", unitPrice: "120" }] }, /line 1.*description/i],
    ];
    for (const [overrides, message] of cases) {
      const result = api.quoteFormRequest(form(overrides));
      assert.equal(result.ok, false, String(message));
      if (!result.ok) assert.match(result.problem, message);
    }
  });

  it("starts lines from a photo draft's suggested scope with quantity and price left blank", () => {
    const lines = load().quoteFormLinesFromScope({
      suggestedScope: ["Break out the slab.", "Lay pavers."],
    });
    assert.deepEqual(lines, [
      { description: "Break out the slab.", quantity: "", unitPrice: "" },
      { description: "Lay pavers.", quantity: "", unitPrice: "" },
    ]);
    assert.deepEqual(load().quoteFormLinesFromScope({}), []);
  });

  it("explains failures in plain words", () => {
    const api = load();
    assert.match(
      api.quoteFormProblem(503, "urn:jarvis:problem:quote-lifecycle-unavailable", ""),
      /Convex/,
    );
    assert.match(
      api.quoteFormProblem(
        422,
        "urn:jarvis:problem:invalid-quote",
        "Quote number must not exceed 100 characters.",
      ),
      /must not exceed 100/,
    );
    assert.match(api.quoteFormProblem(0, "", ""), /not saved/i);
  });

  it("has the form, hidden until the browser HUD shows it", () => {
    assert.match(widget, /id="quote-create" hidden/);
    for (const id of [
      "quote-create-form",
      "quote-create-client",
      "quote-create-new-client",
      "quote-create-number",
      "quote-create-lines",
      "quote-create-add-line",
      "quote-create-gst",
      "quote-create-terms",
      "quote-create-total",
      "quote-create-submit",
      "quote-create-status",
    ]) {
      assert.match(widget, new RegExp(`id="${id}"`), id);
    }
  });

  it("renders client names and lines with text nodes, never innerHTML", () => {
    const piece = widget.match(
      /\/\/ Create quote \(#949\)[\s\S]*?function bindQuoteCreate\(\)/,
    )?.[0];
    assert.ok(piece, "create-quote script not found");
    assert.doesNotMatch(piece, /innerHTML/);
  });
});
