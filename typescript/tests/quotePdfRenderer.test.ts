import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  QuotePdfError,
  renderFinalizedQuotePdf,
  type QuotePdfRenderInput,
} from "../src/quotes/quotePdfRenderer.js";
import type { QuoteSnapshot } from "../src/quotes/quoteLifecycle.js";

const FINGERPRINT = `quote-revision:v1:sha256:${"a".repeat(64)}`;

function snapshot(overrides: Partial<QuoteSnapshot["revision"]> = {}): QuoteSnapshot {
  return {
    aggregate: {
      quoteId: "quote-1",
      ownerId: "owner-1",
      clientId: "client-1",
      number: "Q-2026-001",
      currentRevision: 1,
      currentRevisionId: "revision-1",
      aggregateVersion: 3,
      commercialStatus: "open",
      createdAt: Date.parse("2026-07-20T00:00:00.000Z"),
      updatedAt: Date.parse("2026-07-28T00:00:00.000Z"),
    },
    revision: {
      revisionId: "revision-1",
      ownerId: "owner-1",
      quoteId: "quote-1",
      revision: 1,
      revisionVersion: 3,
      status: "finalized",
      lineItems: [
        { description: "Deck preparation and sanding", quantity: 1, unitPrice: 850 },
        { description: "Two-coat exterior finish", quantity: 1, unitPrice: 420 },
      ],
      subtotal: 1_270,
      taxRate: 0.1,
      tax: 127,
      total: 1_397,
      currency: "AUD",
      validUntil: "2026-08-28",
      notes: "Thank you for the opportunity to quote.",
      termsIncluded: true,
      fingerprint: FINGERPRINT,
      finalizedAt: Date.parse("2026-07-28T00:00:00.000Z"),
      createdAt: Date.parse("2026-07-20T00:00:00.000Z"),
      updatedAt: Date.parse("2026-07-28T00:00:00.000Z"),
      ...overrides,
    },
  };
}

function input(revisionOverrides: Partial<QuoteSnapshot["revision"]> = {}): QuotePdfRenderInput {
  return {
    snapshot: snapshot(revisionOverrides),
    issuer: {
      name: "The Beez Treez Property Solutions",
      abn: "12 345 678 901",
      email: "quotes@example.com",
      phone: "0400 000 000",
      addressLines: ["Seaford VIC 3198"],
    },
    client: {
      name: "Fiona Dabas",
      email: "fiona@example.com",
      addressLines: ["16 King Orchid Drive", "Langwarrin VIC 3910"],
    },
    generatedAt: "2026-07-28T08:00:00.000Z",
  };
}

/** Decodes every hex text string drawn in the PDF, in drawing order. */
function drawnText(pdf: string): string[] {
  return [...pdf.matchAll(/<([0-9A-F]+)> Tj/g)].map((match) =>
    Buffer.from(match[1]!, "hex").toString("latin1"),
  );
}

function separatorCount(pdf: string): number {
  return (pdf.match(/0\.12 w 48\.00 (\d+\.\d+) m 547\.00 \1 l S/g) ?? []).length;
}

function expectCode(action: () => unknown, code: string): void {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof QuotePdfError);
    assert.equal(error.code, code);
    return true;
  });
}

describe("renderFinalizedQuotePdf", () => {
  it("renders a deterministic finalized quote artefact", () => {
    const first = renderFinalizedQuotePdf(input());
    const second = renderFinalizedQuotePdf(input());

    assert.equal(first.mediaType, "application/pdf");
    assert.equal(first.filename, "Quote-Q-2026-001-R1.pdf");
    assert.match(first.digest, /^quote-pdf:v1:sha256:[a-f0-9]{64}$/);
    assert.equal(first.byteLength, first.bytes.byteLength);
    assert.equal(Buffer.from(first.bytes.subarray(0, 8)).toString("ascii"), "%PDF-1.7");
    assert.deepEqual(first.bytes, second.bytes);
    assert.equal(first.digest, second.digest);
  });

  it("fails closed for mutable or corrupt quote snapshots", () => {
    expectCode(
      () => renderFinalizedQuotePdf(input({ status: "reviewed" })),
      "quote-pdf-not-finalized",
    );
    expectCode(
      () => renderFinalizedQuotePdf(input({ fingerprint: undefined })),
      "quote-pdf-fingerprint-invalid",
    );
    expectCode(
      () =>
        renderFinalizedQuotePdf({
          ...input(),
          snapshot: {
            ...input().snapshot,
            aggregate: { ...input().snapshot.aggregate, quoteId: "other-quote" },
          },
        }),
      "quote-pdf-identity-mismatch",
    );
    expectCode(() => renderFinalizedQuotePdf(input({ total: 1_398 })), "quote-pdf-totals-invalid");
  });

  it("encodes hostile PDF syntax as data and sanitises the filename", () => {
    const hostile = input({
      lineItems: [
        {
          description: "Repair ) Tj ET /JavaScript (payload) % fake operator",
          quantity: 1,
          unitPrice: 100,
        },
      ],
      subtotal: 100,
      taxRate: 0.1,
      tax: 10,
      total: 110,
    });
    hostile.snapshot.aggregate.number = "../Q\\7 %";
    const artifact = renderFinalizedQuotePdf(hostile);
    const pdf = Buffer.from(artifact.bytes).toString("latin1");

    assert.equal(artifact.filename, "Quote-Q-7-R1.pdf");
    assert.doesNotMatch(pdf, /Repair \) Tj ET \/JavaScript/);
    assert.doesNotMatch(pdf, /\/JavaScript \(payload\)/);
  });

  it("paginates long quotes while repeating traceable footers", () => {
    const lineItems = Array.from({ length: 60 }, (_, index) => ({
      description: `Line ${index + 1}: remove, prepare and reinstate affected property area`,
      quantity: 1,
      unitPrice: 10,
    }));
    const artifact = renderFinalizedQuotePdf(
      input({ lineItems, subtotal: 600, taxRate: 0.1, tax: 60, total: 660 }),
    );
    const pdf = Buffer.from(artifact.bytes).toString("latin1");
    const pageCount = Number(/\/Count (\d+)/.exec(pdf)?.[1] ?? "0");

    assert.ok(pageCount >= 2);
    assert.equal((pdf.match(/quote-revision:v1:sha256:/g) ?? []).length, pageCount);
    for (let page = 1; page <= pageCount; page += 1) {
      assert.match(pdf, new RegExp(`Page ${page} of ${pageCount}`));
    }
  });

  it("keeps row separators clear of following text ascenders", () => {
    const artifact = renderFinalizedQuotePdf(input());
    const pdf = Buffer.from(artifact.bytes).toString("latin1");
    const textBaselines = [...pdf.matchAll(/\/F1 9\.00 Tf 1 0 0 1 \d+\.\d+ (\d+\.\d+) Tm/g)].map(
      (match) => Number(match[1]),
    );
    assert.ok(separatorCount(pdf) >= 2, "Expected row separators to be drawn.");
    const separatorHeights = [...pdf.matchAll(/0\.12 w 48\.00 (\d+\.\d+) m 547\.00 \1 l S/g)].map(
      (match) => Number(match[1]),
    );

    for (const baseline of textBaselines) {
      assert.equal(
        separatorHeights.some((height) => height > baseline && height - baseline < 8),
        false,
        `A row separator intersects text at baseline ${baseline}.`,
      );
    }
  });

  it("lays the quote out in the owner's branded quote style", () => {
    const pdf = Buffer.from(renderFinalizedQuotePdf(input()).bytes).toString("latin1");
    const text = drawnText(pdf);

    // Header: business name, contact details, document title and dates.
    for (const expected of [
      "The Beez Treez",
      "ABN 12 345 678 901",
      "0400 000 000",
      "quotes@example.com",
      "QUOTE",
      "Q-2026-001",
      "28 July 2026",
      "28 August 2026",
      "PREPARED FOR",
      "Fiona Dabas",
    ]) {
      assert.ok(
        text.some((value) => value.includes(expected)),
        `Expected "${expected}" in the PDF text.`,
      );
    }
    // Lines are priced ex GST; the GST-inclusive total is the headline figure.
    for (const expected of [
      "UNIT PRICE (EX GST)",
      "AMOUNT (EX GST)",
      "Subtotal (ex GST)",
      "GST (10%)",
      "TOTAL (INC GST)",
      "$1,397.00",
    ]) {
      assert.ok(text.includes(expected), `Expected "${expected}" in the PDF text.`);
    }
    // Owner decisions, 7 Dec 2026: 30% deposit or staged payments; how to accept; terms line.
    const joined = text.join(" ");
    assert.match(joined, /30% deposit/);
    assert.match(joined, /paid in agreed stages/);
    assert.match(joined, /TO ACCEPT THIS QUOTE/);
    assert.match(joined, /call or text 0400 000 000/);
    assert.match(joined, /Prices are in Australian dollars\./);
    // Brand colours: black header band and orange accents.
    assert.match(pdf, /0\.067 0\.067 0\.067 rg/);
    assert.match(pdf, /0\.937 0\.490 0\.102 rg/);
    // No bank details are printed on a quote.
    assert.doesNotMatch(joined, /BSB|Account (number|no)/i);
  });

  it("right-aligns money columns on a shared right edge", () => {
    const pdf = Buffer.from(renderFinalizedQuotePdf(input()).bytes).toString("latin1");
    const rightEdges = new Set<string>();
    for (const amount of ["$850.00", "$420.00"]) {
      const hex = Buffer.from(amount, "latin1").toString("hex").toUpperCase();
      const matches = [
        ...pdf.matchAll(
          new RegExp(`/F2 9\\.00 Tf 1 0 0 1 (\\d+\\.\\d+) \\d+\\.\\d+ Tm <${hex}> Tj`, "g"),
        ),
      ];
      assert.equal(matches.length, 1, `Expected one bold amount ${amount}.`);
      // Helvetica-Bold: "$" and digits are 556/1000 em, "." and "," 278/1000 em.
      const width = (7 * 556 + 278) * 0.009;
      rightEdges.add((Number(matches[0]![1]) + width).toFixed(1));
    }
    assert.equal(rightEdges.size, 1, `Amounts end at different x: ${[...rightEdges].join(", ")}`);
  });

  it("omits the payment and acceptance owner phone line when no phone is known", () => {
    const withoutPhone = input();
    delete withoutPhone.issuer.phone;
    const joined = drawnText(
      Buffer.from(renderFinalizedQuotePdf(withoutPhone).bytes).toString("latin1"),
    ).join(" ");
    assert.match(joined, /Reply to this email to accept\./);
    assert.doesNotMatch(joined, /call or text/);
  });

  it("renders multi-line notes as separate lines and still rejects other control characters", () => {
    const pdf = Buffer.from(
      renderFinalizedQuotePdf(input({ notes: "Scope: cut back hedge.\r\nExcludes: stumps." }))
        .bytes,
    ).toString("latin1");
    const text = drawnText(pdf);
    assert.ok(text.includes("Scope: cut back hedge."));
    assert.ok(text.includes("Excludes: stumps."));
    expectCode(
      () => renderFinalizedQuotePdf(input({ notes: "Tab\there" })),
      "quote-pdf-content-invalid",
    );
  });
});
