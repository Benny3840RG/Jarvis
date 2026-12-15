import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  QuotePdfError,
  quoteDepositSplit,
  quotePaymentDetailsFromEnv,
  quoteTaglineFromEnv,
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

  it("continues very long notes onto new pages instead of drawing into the footer", () => {
    const notes = Array.from({ length: 220 }, (_, index) => `N${index + 1}`).join("\n");
    assert.ok(notes.length <= 2_000);
    const pdf = Buffer.from(renderFinalizedQuotePdf(input({ notes })).bytes).toString("latin1");
    const placed = [...pdf.matchAll(/ (-?[\d.]+) Tm <([0-9A-F]+)> Tj/g)].map((match) => ({
      y: Number(match[1]),
      text: Buffer.from(match[2]!, "hex").toString("latin1"),
    }));
    const footerY = Math.max(
      ...placed.filter((item) => /^Page \d+ of \d+$/.test(item.text)).map((item) => item.y),
    );
    const noteYs = placed.filter((item) => /^N\d+$/.test(item.text)).map((item) => item.y);
    assert.equal(noteYs.length, 220);
    assert.ok(Math.min(...noteYs) > footerY + 12, `Note drawn at y=${Math.min(...noteYs)}.`);
    assert.ok(Number(/\/Count (\d+)/.exec(pdf)?.[1] ?? "0") >= 3);
    const joined = drawnText(pdf).join("\n");
    assert.match(joined, /PAYMENT TERMS/);
    assert.match(joined, /ACCEPTING THIS QUOTE/);
  });

  it("continues an oversized client panel onto the next page instead of into the footer", () => {
    const longInput = input();
    longInput.client.addressLines = Array.from({ length: 8 }, (_, index) =>
      `A${index + 1} ${"WWWWWWW ".repeat(19)}`.slice(0, 160),
    );
    const pdf = Buffer.from(renderFinalizedQuotePdf(longInput).bytes).toString("latin1");
    const placed = [...pdf.matchAll(/ (-?[\d.]+) Tm <([0-9A-F]+)> Tj/g)].map((match) => ({
      y: Number(match[1]),
      text: Buffer.from(match[2]!, "hex").toString("latin1"),
    }));
    const footerY = Math.max(
      ...placed.filter((item) => /^Page \d+ of \d+$/.test(item.text)).map((item) => item.y),
    );
    const addressYs = placed.filter((item) => /^(A\d+ )?W{7}/.test(item.text)).map((i) => i.y);
    assert.ok(addressYs.length > 40, `Only ${addressYs.length} address lines drawn.`);
    assert.ok(
      Math.min(...addressYs) > footerY + 12,
      `Address drawn at y=${Math.min(...addressYs)}.`,
    );
    for (let index = 1; index <= 8; index += 1) {
      assert.ok(
        placed.some((item) => item.text.startsWith(`A${index} `)),
        `A${index} missing.`,
      );
    }
  });

  it("keeps quote notes out of the footer wherever the client panel ends", () => {
    for (let lines = 1; lines <= 8; lines += 1) {
      for (let words = 1; words <= 20; words += 1) {
        const value = input({ notes: "NOTE-ONE\nNOTE-TWO" });
        value.client.addressLines = Array.from({ length: lines }, () =>
          "WWWWWWW ".repeat(words).trim(),
        );
        const pdf = Buffer.from(renderFinalizedQuotePdf(value).bytes).toString("latin1");
        const placed = [...pdf.matchAll(/ (-?[\d.]+) Tm <([0-9A-F]+)> Tj/g)].map((match) => ({
          y: Number(match[1]),
          text: Buffer.from(match[2]!, "hex").toString("latin1"),
        }));
        const footerY = Math.max(
          ...placed.filter((item) => /^Page \d+ of \d+$/.test(item.text)).map((item) => item.y),
        );
        const noteYs = placed.filter((item) => /^NOTE-/.test(item.text)).map((item) => item.y);
        assert.equal(noteYs.length, 2, `${lines} lines x ${words} words`);
        assert.ok(
          Math.min(...noteYs) > footerY + 12,
          `${lines} lines x ${words} words: note at y=${Math.min(...noteYs)}.`,
        );
      }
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
    // Owner decisions, 7 Dec 2026: 30% deposit with the amounts worked out, no
    // staged-payment line, numbered acceptance steps, terms line.
    const joined = text.join(" ");
    // Owner feedback, 7 Dec 2026: clearer acceptance, a detailed deposit, no staged payments.
    assert.match(joined, /PAYMENT TERMS/);
    assert.match(joined, /A 30% deposit of \$419\.10 is payable to accept this quote\./);
    assert.match(joined, /The balance of \$977\.90 is due on completion of the works\./);
    assert.match(joined, /Payment details are sent when you accept\./);
    assert.doesNotMatch(joined, /stages/);
    // Owner feedback, 10 Dec 2026: polite, and paying the deposit is the acceptance.
    assert.match(joined, /ACCEPTING THIS QUOTE/);
    assert.match(joined, /Thank you for the opportunity to quote on this work\./);
    assert.match(
      joined,
      /Paying the deposit of \$419\.10 confirms your acceptance of this quote\./,
    );
    assert.match(
      joined,
      /For the payment details, just reply to this email or text 0400 000 000 and we'll send them through\./,
    );
    // The sample client has no phone number, so no promise of a text.
    assert.match(
      joined,
      /Once it's received, we'll be in touch to confirm and give you an approximate start date\./,
    );
    assert.doesNotMatch(joined, /we'll text you/);
    assert.doesNotMatch(joined, /HOW TO ACCEPT|I accept/);
    // Owner feedback, 10 Dec 2026: validity sits in the header as a number of days.
    assert.doesNotMatch(joined, /valid until|Valid until/);
    assert.ok(text.includes("Valid for"));
    assert.ok(text.includes("31 days"));
    // Owner decision, 10 Dec 2026: no signature lines; acceptance is by reply.
    for (const label of ["Name", "Signature", "Date"]) assert.ok(!text.includes(label));
    // Owner feedback, 10 Dec 2026: quote notes come before the pricing table.
    assert.ok(text.indexOf("QUOTE NOTES") < text.indexOf("DESCRIPTION"));
    assert.ok(text.indexOf("PAYMENT TERMS") < text.indexOf("ACCEPTING THIS QUOTE"));
    // Owner feedback, 10 Dec 2026: removed so the terms sit neatly beside the totals.
    assert.doesNotMatch(joined, /Prices are in Australian dollars/);
    assert.match(joined, /Our terms and conditions form part of this quote\./);
    // The issuer's contact details are in the footer of every page.
    assert.match(
      joined,
      /The Beez Treez Property Solutions \| ABN 12 345 678 901 \| Ph 0400 000 000/,
    );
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

  it("promises a confirmation text only when the client has a phone number", () => {
    const withPhone = input();
    withPhone.client.phone = "0411 111 111";
    const joined = drawnText(
      Buffer.from(renderFinalizedQuotePdf(withPhone).bytes).toString("latin1"),
    ).join(" ");
    assert.match(
      joined,
      /Once it's received, we'll text you to confirm and give you an approximate start date\./,
    );
  });

  it("omits the payment and acceptance owner phone line when no phone is known", () => {
    const withoutPhone = input();
    delete withoutPhone.issuer.phone;
    const joined = drawnText(
      Buffer.from(renderFinalizedQuotePdf(withoutPhone).bytes).toString("latin1"),
    ).join(" ");
    assert.match(joined, /just reply to this email and we'll send them through\./);
    assert.doesNotMatch(joined, /or text/);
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

  it("measures non-ASCII WinAnsi characters conservatively so wrapped lines stay in their column", () => {
    const description = "\u2014".repeat(60);
    const pdf = Buffer.from(
      renderFinalizedQuotePdf(
        input({
          lineItems: [{ description, quantity: 1, unitPrice: 100 }],
          subtotal: 100,
          taxRate: 0.1,
          tax: 10,
          total: 110,
        }),
      ).bytes,
    ).toString("latin1");
    const dashLines = drawnText(pdf).filter((value) => /^\x97+$/.test(value));
    assert.equal(dashLines.join("").length, 60);
    // Helvetica's em dash is 1000/1000 em: at 9 pt the 240 pt column holds 26.
    for (const line of dashLines) assert.ok(line.length <= 26, `Line of ${line.length} em dashes.`);
  });

  it("never truncates long issuer, client, contact or quote-number text", () => {
    const words = (prefix: string, count: number): string =>
      Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(" ");
    const longQuote = input({
      lineItems: Array.from({ length: 60 }, (_, index) => ({
        description: `Line ${index + 1}`,
        quantity: 1,
        unitPrice: 10,
      })),
      subtotal: 600,
      taxRate: 0.1,
      tax: 60,
      total: 660,
    });
    longQuote.issuer.name = words("Issuer", 15).slice(0, 120);
    longQuote.issuer.email = `${"e".repeat(90)}@example.com`;
    longQuote.client.name = words("Client", 15).slice(0, 120);
    longQuote.client.addressLines = [words("Street", 22).slice(0, 160)];
    longQuote.snapshot.aggregate.number = words("N", 30).slice(0, 120);
    const pdf = Buffer.from(renderFinalizedQuotePdf(longQuote).bytes).toString("latin1");
    const pageCount = Number(/\/Count (\d+)/.exec(pdf)?.[1] ?? "0");
    const joined = drawnText(pdf).join(" ");
    assert.ok(pageCount >= 2);

    const tokens = (value: string): string[] => value.split(" ").filter(Boolean);
    for (const token of tokens(longQuote.issuer.name)) {
      const count = joined.split(" ").filter((word) => word === token).length;
      assert.ok(
        count >= pageCount,
        `Issuer token ${token} drawn ${count} times on ${pageCount} pages.`,
      );
    }
    const joinedWords = new Set(joined.split(" "));
    for (const token of [
      ...tokens(longQuote.client.name),
      ...tokens(longQuote.client.addressLines[0]!),
      ...tokens(longQuote.snapshot.aggregate.number),
    ]) {
      assert.ok(joinedWords.has(token), `Expected ${token} in the PDF text.`);
    }
    assert.ok(joined.replace(/ /g, "").includes(longQuote.issuer.email.replace(/ /g, "")));
  });

  it("keeps every drawn line on the page when issuer contact details are at their limits", () => {
    const words = (prefix: string, count: number): string =>
      Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(" ");
    const crowded = input();
    crowded.issuer.addressLines = Array.from({ length: 8 }, (_, line) =>
      words(`A${line}w`, 40).slice(0, 160),
    );
    crowded.issuer.email = `${"m".repeat(300)}@example.com`;
    crowded.issuer.name = "W".repeat(120);
    const pdf = Buffer.from(renderFinalizedQuotePdf(crowded).bytes).toString("latin1");
    const baselines = [...pdf.matchAll(/Tf 1 0 0 1 (-?\d+\.\d+) (-?\d+\.\d+) Tm/g)].map(
      (match) => ({
        x: Number(match[1]),
        y: Number(match[2]),
      }),
    );
    for (const { x, y } of baselines) {
      assert.ok(y >= 8 && y <= 834, `Text drawn off the page at y=${y}.`);
      assert.ok(x >= 0 && x <= 595, `Text drawn off the page at x=${x}.`);
    }
    const joined = new Set(drawnText(pdf).join(" ").split(" "));
    for (const address of crowded.issuer.addressLines) {
      for (const token of address.split(" ").filter(Boolean)) {
        assert.ok(joined.has(token), `Expected issuer address token ${token}.`);
      }
    }
    assert.match(drawnText(pdf).join(" "), /TOTAL \(INC GST\)/);
  });

  it("prints bank transfer details with the quote number as the payment reference", () => {
    const withBank = {
      ...input(),
      payment: {
        accountName: "Example Trading",
        bsb: "123-456",
        accountNumber: "98765432",
        payId: "0400 000 000",
      },
    };
    const text = drawnText(Buffer.from(renderFinalizedQuotePdf(withBank).bytes).toString("latin1"));
    const joined = text.join(" ");
    for (const expected of [
      "BANK TRANSFER DETAILS",
      "Account name",
      "Example Trading",
      "BSB",
      "123-456",
      "Account number",
      "98765432",
      "PayID",
      "Payment reference",
      "Quote Q-2026-001",
    ]) {
      assert.ok(text.includes(expected), `Expected "${expected}" in the PDF text.`);
    }
    assert.match(
      joined,
      /Paying the deposit of \$\d[\d,]*\.\d\d confirms your acceptance of this quote\./,
    );
    assert.doesNotMatch(joined, /For the payment details/);
    assert.match(joined, /Please use Quote Q-2026-001 as your payment reference\./);
    assert.doesNotMatch(joined, /Payment details are sent/);
  });

  it("rejects malformed bank details instead of printing them", () => {
    for (const payment of [
      { accountName: "Example", bsb: "12-3456", accountNumber: "98765432" },
      { accountName: "Example", bsb: "123-456", accountNumber: "98AB" },
      { accountName: "", bsb: "123-456", accountNumber: "98765432" },
      { accountName: "Example", bsb: "123-456", accountNumber: "1   " },
      { accountName: "Example", bsb: "123-456", accountNumber: "12 3" },
      { accountName: "Example", bsb: "123-456", accountNumber: "1234 " },
      { accountName: "Exa\u0001mple", bsb: "123-456", accountNumber: "98765432" },
      { accountName: "Example", bsb: "123-456", accountNumber: "98765432", payId: "0400\u2603" },
    ]) {
      expectCode(
        () => renderFinalizedQuotePdf({ ...input(), payment }),
        "quote-pdf-payment-invalid",
      );
    }
  });

  it("accepts account numbers with formatting spaces between digits", () => {
    for (const accountNumber of ["1234", "1255 3206", "12 345 678", "1234567890123456789"]) {
      const pdf = renderFinalizedQuotePdf({
        ...input(),
        payment: { accountName: "Example", bsb: "123-456", accountNumber },
      });
      assert.ok(pdf.bytes.length > 0, accountNumber);
    }
  });

  it("lines up the acceptance and bank transfer boxes side by side", () => {
    const pdf = Buffer.from(
      renderFinalizedQuotePdf({
        ...input(),
        payment: { accountName: "Example", bsb: "123-456", accountNumber: "98765432" },
      }).bytes,
    ).toString("latin1");
    const yOf = (text: string): number => {
      const hex = Buffer.from(text, "latin1").toString("hex").toUpperCase();
      const match = new RegExp(` (-?[\\d.]+) Tm <${hex}> Tj`).exec(pdf);
      assert.ok(match, `${text} not drawn`);
      return Number(match[1]);
    };
    assert.equal(yOf("ACCEPTING THIS QUOTE"), yOf("BANK TRANSFER DETAILS"));
    // Owner feedback, 10 Dec 2026: the acceptance box fits its text, with no empty gap.
    const boxes = [
      ...pdf.matchAll(/0\.860 0\.860 0\.860 RG 0\.50 w ([\d.]+) ([\d.]+) [\d.]+ ([\d.]+) re S/g),
    ].map((match) => ({ x: Number(match[1]), bottom: Number(match[2]), height: Number(match[3]) }));
    const accept = boxes.find(
      (box) =>
        box.x === 48 && Math.abs(box.bottom + box.height - 19 - yOf("ACCEPTING THIS QUOTE")) < 0.01,
    )!;
    assert.ok(accept, "Acceptance box not found.");
    const bank = boxes.find(
      (box) =>
        box.x > 48 && Math.abs(box.bottom + box.height - 19 - yOf("BANK TRANSFER DETAILS")) < 0.01,
    )!;
    assert.ok(bank, "Bank transfer box not found.");
    // Tops align; bottoms are free to differ because each box fits its content.
    assert.ok(Math.abs(accept.bottom + accept.height - (bank.bottom + bank.height)) < 0.01);
    const placed = [...pdf.matchAll(/ ([\d.]+) Tm <([0-9A-F]+)> Tj/g)].map((match) => ({
      y: Number(match[1]),
      text: Buffer.from(match[2]!, "hex").toString("latin1"),
    }));
    const lastLineY = Math.min(
      ...placed
        .filter((item) => item.y > accept.bottom && item.y < accept.bottom + accept.height)
        .map((item) => item.y),
    );
    assert.ok(lastLineY - accept.bottom <= 16, `Gap of ${lastLineY - accept.bottom}pt below text.`);
    assert.ok(yOf("BANK TRANSFER DETAILS") < yOf("TOTAL (INC GST)"));
  });

  it("draws the total row like the payment reference: light orange, orange border", () => {
    const pdf = Buffer.from(renderFinalizedQuotePdf(input()).bytes).toString("latin1");
    const hex = (text: string): string => Buffer.from(text, "latin1").toString("hex").toUpperCase();
    // Owner feedback, 10 Dec 2026: match the highlighted "Quote ..." reference block.
    for (const text of ["TOTAL (INC GST)", "$1,397.00"]) {
      assert.match(pdf, new RegExp(`BT 0\\.067 0\\.067 0\\.067 rg [^\\n]*<${hex(text)}> Tj`));
    }
    assert.match(pdf, /0\.996 0\.937 0\.886 rg [\d.]+ [\d.]+ [\d.]+ 36\.00 re f/);
    assert.match(pdf, /0\.937 0\.490 0\.102 RG [\d.]+ w [\d.]+ [\d.]+ [\d.]+ 36\.00 re S/);
  });

  it("states validity in days from the issue date", () => {
    const days = (validUntil: string): string[] =>
      drawnText(
        Buffer.from(renderFinalizedQuotePdf(input({ validUntil })).bytes).toString("latin1"),
      );
    assert.ok(days("2026-08-27").includes("30 days"));
    assert.ok(days("2026-07-29").includes("1 day"));
    // A date on or before the issue date is shown as a date, never as 0 or negative days.
    const same = days("2026-07-28");
    assert.ok(same.includes("Valid until"));
    assert.ok(same.includes("28 July 2026"));
    // An impossible date is shown as written, never turned into a day count or a
    // normalised date (2026-02-31 is not 3 March).
    const impossible = days("2026-02-31");
    assert.ok(impossible.includes("Valid until"));
    assert.ok(impossible.includes("2026-02-31"));
    assert.ok(!impossible.some((value) => / days?$/.test(value)));
    assert.ok(!impossible.some((value) => value.includes("February") || value.includes("March")));
  });

  it("dates the quote in the business's timezone, not UTC", () => {
    // 8 pm UTC on 28 July is 6 am on 29 July in Melbourne (AEST, UTC+10).
    const late = input({ finalizedAt: Date.parse("2026-07-28T20:00:00.000Z") });
    const melbourne = drawnText(
      Buffer.from(renderFinalizedQuotePdf(late).bytes).toString("latin1"),
    );
    assert.ok(melbourne.includes("29 July 2026"), melbourne.join("|"));
    assert.ok(!melbourne.includes("28 July 2026"));
    const utc = drawnText(
      Buffer.from(renderFinalizedQuotePdf({ ...late, timeZone: "UTC" }).bytes).toString("latin1"),
    );
    assert.ok(utc.includes("28 July 2026"));
    // Validity days count from the local issue date: 29 July to 27 August is 29 days.
    const valid = drawnText(
      Buffer.from(
        renderFinalizedQuotePdf(
          input({ finalizedAt: Date.parse("2026-07-28T20:00:00.000Z"), validUntil: "2026-08-27" }),
        ).bytes,
      ).toString("latin1"),
    );
    assert.ok(valid.includes("29 days"));
    expectCode(
      () => renderFinalizedQuotePdf({ ...input(), timeZone: "Not/AZone" }),
      "quote-pdf-timezone-invalid",
    );
  });

  it("prints the tagline under the business name in italics", () => {
    const tagline = "For all those random jobs when you're not sure who to call";
    const pdf = Buffer.from(renderFinalizedQuotePdf({ ...input(), tagline }).bytes).toString(
      "latin1",
    );
    const hex = Buffer.from(tagline, "latin1").toString("hex").toUpperCase();
    assert.match(pdf, new RegExp(`/F3 [\\d.]+ Tf[^\\n]*<${hex}> Tj`));
    assert.match(pdf, /\/BaseFont \/Helvetica-Oblique/);
    const without = drawnText(
      Buffer.from(renderFinalizedQuotePdf(input()).bytes).toString("latin1"),
    );
    assert.ok(!without.includes(tagline));
  });

  it("reads the tagline from the environment and rejects unprintable or long values", () => {
    assert.equal(quoteTaglineFromEnv({}), undefined);
    assert.equal(quoteTaglineFromEnv({ JARVIS_QUOTE_TAGLINE: "  " }), undefined);
    assert.equal(quoteTaglineFromEnv({ JARVIS_QUOTE_TAGLINE: " Hello " }), "Hello");
    expectCode(
      () => quoteTaglineFromEnv({ JARVIS_QUOTE_TAGLINE: "x".repeat(101) }),
      "quote-pdf-tagline-invalid",
    );
    expectCode(
      () => quoteTaglineFromEnv({ JARVIS_QUOTE_TAGLINE: "bad\u0001" }),
      "quote-pdf-tagline-invalid",
    );
  });

  it("splits the total into a deposit and a balance that add up exactly", () => {
    assert.deepEqual(quoteDepositSplit(1_397), { deposit: 419.1, balance: 977.9 });
    assert.deepEqual(quoteDepositSplit(882), { deposit: 264.6, balance: 617.4 });
    for (const total of [0, 0.01, 0.05, 99.99, 1_234.57, 33_333.33]) {
      const { deposit, balance } = quoteDepositSplit(total);
      assert.equal(
        Math.round((deposit + balance) * 100),
        Math.round(total * 100),
        `total ${total}`,
      );
    }
  });

  it("reads bank details from server settings, all or nothing", () => {
    assert.equal(quotePaymentDetailsFromEnv({}), undefined);
    assert.deepEqual(
      quotePaymentDetailsFromEnv({
        JARVIS_QUOTE_BANK_ACCOUNT_NAME: " Example Trading ",
        JARVIS_QUOTE_BANK_BSB: "123-456",
        JARVIS_QUOTE_BANK_ACCOUNT_NUMBER: "98765432",
      }),
      { accountName: "Example Trading", bsb: "123-456", accountNumber: "98765432" },
    );
    assert.deepEqual(
      quotePaymentDetailsFromEnv({
        JARVIS_QUOTE_BANK_ACCOUNT_NAME: "Example Trading",
        JARVIS_QUOTE_BANK_BSB: "123-456",
        JARVIS_QUOTE_BANK_ACCOUNT_NUMBER: "98765432",
        JARVIS_QUOTE_PAYID: "0400 000 000",
      })?.payId,
      "0400 000 000",
    );
    for (const partial of [
      { JARVIS_QUOTE_BANK_BSB: "123-456" },
      { JARVIS_QUOTE_PAYID: "0400 000 000" },
      { JARVIS_QUOTE_BANK_ACCOUNT_NAME: "Example", JARVIS_QUOTE_BANK_ACCOUNT_NUMBER: "1234" },
    ]) {
      expectCode(() => quotePaymentDetailsFromEnv(partial), "quote-pdf-payment-config-incomplete");
    }
  });

  it("fits a typical two-line quote on one page, with or without bank details", () => {
    const pageCount = (value: QuotePdfRenderInput): number =>
      Number(
        /\/Count (\d+)/.exec(
          Buffer.from(renderFinalizedQuotePdf(value).bytes).toString("latin1"),
        )?.[1],
      );
    const notes =
      "Scope: cut back hedge growth beyond the roofline; trim and reshape the hedge face; remove overhanging branches; remove all green waste; leave the area clean.\nExcludes: stump and root removal, and pruning of other vegetation.";
    assert.equal(pageCount(input({ notes })), 1);
    assert.equal(
      pageCount({
        ...input({ notes }),
        payment: {
          accountName: "Example",
          bsb: "123-456",
          accountNumber: "98765432",
          payId: "0400 000 000",
        },
      }),
      1,
    );
  });
});
