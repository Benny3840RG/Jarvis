import { createHash } from "node:crypto";

import type { QuoteSnapshot } from "./quoteLifecycle.js";

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const FINGERPRINT_PATTERN = /^quote-revision:v1:sha256:[a-f0-9]{64}$/;
const WINDOWS_1252: Readonly<Record<string, number>> = {
  "€": 0x80,
  "‚": 0x82,
  ƒ: 0x83,
  "„": 0x84,
  "…": 0x85,
  "†": 0x86,
  "‡": 0x87,
  ˆ: 0x88,
  "‰": 0x89,
  Š: 0x8a,
  "‹": 0x8b,
  Œ: 0x8c,
  Ž: 0x8e,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "•": 0x95,
  "–": 0x96,
  "—": 0x97,
  "˜": 0x98,
  "™": 0x99,
  š: 0x9a,
  "›": 0x9b,
  œ: 0x9c,
  ž: 0x9e,
  Ÿ: 0x9f,
};

export type QuotePdfParty = {
  name: string;
  abn?: string;
  email?: string;
  phone?: string;
  addressLines?: string[];
};

export type QuotePdfRenderInput = {
  snapshot: QuoteSnapshot;
  issuer: QuotePdfParty;
  client: QuotePdfParty;
  generatedAt: string;
};

export type QuotePdfArtifact = {
  bytes: Uint8Array;
  byteLength: number;
  digest: string;
  filename: string;
  mediaType: "application/pdf";
};

export class QuotePdfError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "QuotePdfError";
  }
}

type FontName = "F1" | "F2";
type Page = { commands: string[] };

function fail(code: string): never {
  throw new QuotePdfError(code);
}

function money(value: number): string {
  return new Intl.NumberFormat("en-AU", {
    style: "currency",
    currency: "AUD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: true,
  }).format(value);
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function windows1252Bytes(value: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code === undefined || code === 0 || code < 32 || code === 127) {
      fail("quote-pdf-content-invalid");
    }
    if (code <= 0x7e || (code >= 0xa0 && code <= 0xff)) {
      bytes.push(code);
      continue;
    }
    const mapped = WINDOWS_1252[character];
    if (mapped === undefined) fail("quote-pdf-content-invalid");
    bytes.push(mapped);
  }
  return Uint8Array.from(bytes);
}

function textHex(value: string): string {
  return `<${Buffer.from(windows1252Bytes(value)).toString("hex").toUpperCase()}>`;
}

function validateText(value: string | undefined, max: number, required = false): void {
  if (value === undefined) {
    if (required) fail("quote-pdf-party-invalid");
    return;
  }
  if ((required && !value.trim()) || value.length > max) fail("quote-pdf-party-invalid");
  windows1252Bytes(value);
}

function validateParty(party: QuotePdfParty): void {
  validateText(party.name, 120, true);
  validateText(party.abn, 40);
  validateText(party.email, 320);
  validateText(party.phone, 60);
  if ((party.addressLines?.length ?? 0) > 8) fail("quote-pdf-limit-exceeded");
  for (const line of party.addressLines ?? []) validateText(line, 160);
}

function validateSnapshot(snapshot: QuoteSnapshot): void {
  const { aggregate, revision } = snapshot;
  if (revision.status !== "finalized") fail("quote-pdf-not-finalized");
  if (!revision.fingerprint || !FINGERPRINT_PATTERN.test(revision.fingerprint)) {
    fail("quote-pdf-fingerprint-invalid");
  }
  if (
    aggregate.quoteId !== revision.quoteId ||
    aggregate.ownerId !== revision.ownerId ||
    aggregate.currentRevision !== revision.revision ||
    aggregate.currentRevisionId !== revision.revisionId
  ) {
    fail("quote-pdf-identity-mismatch");
  }
  if (revision.lineItems.length > 200) fail("quote-pdf-limit-exceeded");
  let subtotal = 0;
  for (const item of revision.lineItems) {
    if (!item.description.trim() || item.description.length > 160) {
      fail("quote-pdf-content-invalid");
    }
    windows1252Bytes(item.description);
    if (
      !Number.isFinite(item.quantity) ||
      item.quantity < 0 ||
      !Number.isFinite(item.unitPrice) ||
      item.unitPrice < 0
    ) {
      fail("quote-pdf-totals-invalid");
    }
    subtotal += item.quantity * item.unitPrice;
  }
  const taxRate = revision.taxRate ?? 0;
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1) {
    fail("quote-pdf-totals-invalid");
  }
  const expectedSubtotal = roundMoney(subtotal);
  const expectedTax = roundMoney(expectedSubtotal * taxRate);
  if (
    !Number.isFinite(revision.subtotal) ||
    !Number.isFinite(revision.tax) ||
    !Number.isFinite(revision.total) ||
    revision.subtotal !== expectedSubtotal ||
    revision.tax !== expectedTax ||
    revision.total !== roundMoney(expectedSubtotal + expectedTax)
  ) {
    fail("quote-pdf-totals-invalid");
  }
  validateText(aggregate.number, 120, true);
  validateText(revision.validUntil, 40);
  if ((revision.notes?.length ?? 0) > 2_000) fail("quote-pdf-limit-exceeded");
  // Line breaks separate note paragraphs; every other control character is rejected.
  if (revision.notes !== undefined) {
    for (const line of revision.notes.split(/\r?\n/u)) windows1252Bytes(line);
  }
}

// Helvetica and Helvetica-Bold advance widths (1/1000 em) for ASCII 32-126,
// from the standard Adobe font metrics. Other WinAnsi characters are measured
// as a full em (1000), the widest Helvetica glyph, so wrapped text never overflows.
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELVETICA_BOLD_WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

type Rgb = readonly [number, number, number];
const INK: Rgb = [0.067, 0.067, 0.067];
const ORANGE: Rgb = [0.937, 0.49, 0.102];
const WHITE: Rgb = [1, 1, 1];
const MUTED: Rgb = [0.42, 0.42, 0.42];
const HEADER_MUTED: Rgb = [0.85, 0.85, 0.85];
const RULE: Rgb = [0.85, 0.85, 0.85];
const PANEL: Rgb = [0.949, 0.949, 0.949];

const LEFT = 48;
const RIGHT = 547;
const CONTENT_BOTTOM = 96;
const HEADER_FLOOR = 640;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Owner decision, 7 Dec 2026: a 30% deposit, or staged payments for larger jobs. */
const PAYMENT_TERMS =
  "A 30% deposit is payable on acceptance, with the balance on completion. Larger jobs can be paid in agreed stages instead.";
const PRICE_TERMS =
  "Prices are in Australian dollars. Work is carried out as described above; anything outside the scope is quoted separately before it is done.";

function rgb(colour: Rgb): string {
  return colour.map((part) => part.toFixed(3)).join(" ");
}

function textWidth(value: string, size: number, font: FontName = "F1"): number {
  const widths = font === "F2" ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  let total = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    total += code >= 32 && code <= 126 ? widths[code - 32]! : 1000;
  }
  return (total * size) / 1000;
}

/** Wraps text to a width in points, breaking words that are wider than a line. */
function wrap(value: string, maxWidth: number, size: number, font: FontName = "F1"): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r?\n/u)) {
    const words = paragraph.trim().split(/\s+/u).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (textWidth(candidate, size, font) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) lines.push(current);
      let rest = word;
      while (textWidth(rest, size, font) > maxWidth) {
        let cut = rest.length - 1;
        while (cut > 1 && textWidth(rest.slice(0, cut), size, font) > maxWidth) cut -= 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      current = rest;
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawText(
  page: Page,
  value: string,
  x: number,
  y: number,
  size = 10,
  font: FontName = "F1",
  colour: Rgb = INK,
): void {
  page.commands.push(
    `BT ${rgb(colour)} rg /${font} ${size.toFixed(2)} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(
      2,
    )} Tm ${textHex(value)} Tj ET`,
  );
}

function drawRight(
  page: Page,
  value: string,
  right: number,
  y: number,
  size = 10,
  font: FontName = "F1",
  colour: Rgb = INK,
): void {
  drawText(page, value, right - textWidth(value, size, font), y, size, font, colour);
}

function drawLine(
  page: Page,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  colour: Rgb = RULE,
): void {
  page.commands.push(`${rgb(colour)} RG`);
  page.commands.push(
    `0.12 w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`,
  );
}

function fillRect(
  page: Page,
  x: number,
  y: number,
  width: number,
  height: number,
  colour: Rgb,
): void {
  page.commands.push(
    `${rgb(colour)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f`,
  );
}

function strokeRect(
  page: Page,
  x: number,
  y: number,
  width: number,
  height: number,
  colour: Rgb,
  lineWidth: number,
): void {
  page.commands.push(
    `${rgb(colour)} RG ${lineWidth.toFixed(2)} w ${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(
      2,
    )} ${height.toFixed(2)} re S`,
  );
}

/** `2026-08-28` → `28 August 2026`; any other text is shown as written. */
function longDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return value;
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return value;
  return `${Number(match[3])} ${month} ${match[1]}`;
}

function contactLines(party: QuotePdfParty): string[] {
  return [
    ...(party.abn ? [`ABN ${party.abn}`] : []),
    ...(party.phone ? [party.phone] : []),
    ...(party.email ? [party.email] : []),
    ...(party.addressLines ?? []),
  ];
}

function safeFilenameToken(value: string): string {
  const token = value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);
  return token || "Quote";
}

function pdfDate(iso: string): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString() !== iso) {
    fail("quote-pdf-content-invalid");
  }
  const date = new Date(timestamp);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(
    date.getUTCDate(),
  )}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function buildPages(input: QuotePdfRenderInput): Page[] {
  const { snapshot, issuer, client } = input;
  const { aggregate, revision } = snapshot;
  const pages: Page[] = [];
  let page!: Page;
  let y = 0;
  const contact = contactLines(issuer).flatMap((line) => wrap(line, 155, 9));
  // Contact details that would push the header band below this line are drawn
  // in the body instead, where they paginate like everything else.
  const contactInHeader = 808 - (contact.length - 1) * 13 >= HEADER_FLOOR;

  const fullHeader = (): void => {
    const nameLines = wrap(issuer.name, 170, 16, "F2");
    const details: [string, string][] = [
      ["Quote No.", aggregate.number],
      [
        "Date",
        longDate(new Date(revision.finalizedAt ?? revision.updatedAt).toISOString().slice(0, 10)),
      ],
      ...(revision.validUntil
        ? ([["Valid until", longDate(revision.validUntil)]] as [string, string][])
        : []),
      ...(revision.revision > 1
        ? ([["Revision", String(revision.revision)]] as [string, string][])
        : []),
    ];
    // Long values shrink to 7 pt, then wrap onto further lines; nothing is cut off.
    const detailRows = details.map(([label, value]) => {
      let size = 9;
      while (size > 7 && textWidth(value, size, "F2") > 95) size -= 0.5;
      return { label, size, lines: wrap(value, 95, size, "F2") };
    });
    let detailsY = 780;
    const detailBaselines = detailRows.map((row) => {
      const baseline = detailsY;
      detailsY -= 14 + (row.lines.length - 1) * (row.size + 2);
      return baseline;
    });
    const lowest = Math.min(
      808 - (nameLines.length - 1) * 19,
      contactInHeader ? 808 - (contact.length - 1) * 13 : 808,
      detailsY + 14,
    );
    const bottom = Math.min(722, lowest - 16);
    fillRect(page, 0, bottom, A4_WIDTH, A4_HEIGHT - bottom, INK);
    fillRect(page, 0, bottom - 4, A4_WIDTH, 4, ORANGE);
    nameLines.forEach((line, index) =>
      drawText(page, line, LEFT, 808 - index * 19, 16, "F2", ORANGE),
    );
    if (contactInHeader) {
      contact.forEach((line, index) =>
        drawText(page, line, 232, 808 - index * 13, 9, "F1", HEADER_MUTED),
      );
    }
    drawRight(page, "QUOTE", RIGHT, 800, 24, "F2", WHITE);
    detailRows.forEach((row, index) => {
      const rowY = detailBaselines[index]!;
      drawText(page, row.label, RIGHT - 150, rowY, 8.5, "F2", ORANGE);
      row.lines.forEach((line, lineIndex) =>
        drawRight(page, line, RIGHT, rowY - lineIndex * (row.size + 2), row.size, "F2", WHITE),
      );
    });
    y = bottom - 30;
  };

  const continuationHeader = (): void => {
    const nameLines = wrap(issuer.name, 250, 12, "F2");
    const labelLines = wrap(`QUOTE ${aggregate.number} (continued)`, 240, 10, "F2");
    const bottom = Math.min(
      790,
      810 - (nameLines.length - 1) * 14 - 16,
      810 - (labelLines.length - 1) * 12 - 16,
    );
    fillRect(page, 0, bottom, A4_WIDTH, A4_HEIGHT - bottom, INK);
    fillRect(page, 0, bottom - 4, A4_WIDTH, 4, ORANGE);
    nameLines.forEach((line, index) =>
      drawText(page, line, LEFT, 810 - index * 14, 12, "F2", ORANGE),
    );
    labelLines.forEach((line, index) =>
      drawRight(page, line, RIGHT, 810 - index * 12, 10, "F2", WHITE),
    );
    y = bottom - 30;
  };

  const startPage = (): void => {
    page = { commands: [] };
    pages.push(page);
    if (pages.length === 1) fullHeader();
    else continuationHeader();
  };

  const ensure = (height: number): boolean => {
    if (y - height >= CONTENT_BOTTOM) return false;
    startPage();
    return true;
  };

  const tableHeader = (): void => {
    fillRect(page, LEFT, y - 20, RIGHT - LEFT, 20, INK);
    drawText(page, "DESCRIPTION", 56, y - 13, 8, "F2", WHITE);
    drawRight(page, "QTY", 330, y - 13, 8, "F2", WHITE);
    drawRight(page, "UNIT PRICE (EX GST)", 440, y - 13, 8, "F2", WHITE);
    drawRight(page, "AMOUNT (EX GST)", 539, y - 13, 8, "F2", WHITE);
    y -= 20;
  };

  const heading = (value: string): void => {
    drawText(page, value, LEFT, y, 10, "F2", ORANGE);
    y -= 15;
  };

  const paragraph = (value: string, size = 9, colour: Rgb = INK): void => {
    const step = size + 3;
    for (const line of wrap(value, RIGHT - LEFT, size)) {
      ensure(step);
      if (line) drawText(page, line, LEFT, y, size, "F1", colour);
      y -= step;
    }
  };

  startPage();

  if (!contactInHeader) {
    drawText(page, "FROM", LEFT, y, 8, "F2", ORANGE);
    y -= 15;
    for (const line of contactLines(issuer).flatMap((detail) => wrap(detail, RIGHT - LEFT, 9))) {
      ensure(12);
      drawText(page, line, LEFT, y, 9, "F1", MUTED);
      y -= 12;
    }
    y -= 14;
    ensure(40);
  }

  // Prepared for.
  const clientDetails = [
    ...(client.addressLines ?? []),
    [client.email, client.phone].filter(Boolean).join(" · "),
  ].filter(Boolean);
  drawText(page, "PREPARED FOR", LEFT, y, 8, "F2", ORANGE);
  y -= 17;
  for (const line of wrap(client.name, RIGHT - LEFT, 13, "F2")) {
    ensure(16);
    drawText(page, line, LEFT, y, 13, "F2");
    y -= 15;
  }
  for (const line of clientDetails.flatMap((detail) => wrap(detail, RIGHT - LEFT, 9))) {
    ensure(12);
    drawText(page, line, LEFT, y, 9, "F1", MUTED);
    y -= 12;
  }
  y -= 6;
  drawLine(page, LEFT, y, RIGHT, y);
  y -= 18;

  // Line items, priced ex GST.
  ensure(60);
  tableHeader();
  for (const item of revision.lineItems) {
    const descriptionLines = wrap(item.description, 240, 9);
    const rowHeight = descriptionLines.length * 12 + 10;
    if (ensure(rowHeight)) tableHeader();
    const baseline = y - 14;
    descriptionLines.forEach((line, index) => drawText(page, line, 56, baseline - index * 12, 9));
    drawRight(page, String(item.quantity), 330, baseline, 9);
    drawRight(page, money(item.unitPrice), 440, baseline, 9);
    drawRight(page, money(roundMoney(item.quantity * item.unitPrice)), 539, baseline, 9, "F2");
    y -= rowHeight;
    drawLine(page, LEFT, y, RIGHT, y);
  }

  // Totals: ex GST, GST, and the GST-inclusive total as the headline figure.
  y -= 14;
  ensure(72);
  const boxLeft = RIGHT - 210;
  const boxTop = y;
  const totalRow = (label: string, value: string): void => {
    drawText(page, label, boxLeft + 10, y - 14, 9);
    drawRight(page, value, RIGHT - 8, y - 14, 9, "F2");
    y -= 21;
    drawLine(page, boxLeft, y, RIGHT, y);
  };
  totalRow("Subtotal (ex GST)", money(revision.subtotal));
  totalRow(`GST (${((revision.taxRate ?? 0) * 100).toFixed(0)}%)`, money(revision.tax));
  fillRect(page, boxLeft, y - 28, 210, 28, INK);
  drawText(page, "TOTAL (INC GST)", boxLeft + 10, y - 18, 10.5, "F2", WHITE);
  drawRight(page, money(revision.total), RIGHT - 8, y - 19, 14, "F2", ORANGE);
  y -= 28;
  strokeRect(page, boxLeft, y, 210, boxTop - y, ORANGE, 1);
  y -= 26;

  if (revision.notes) {
    ensure(40);
    heading("NOTES");
    paragraph(revision.notes);
    y -= 10;
  }

  ensure(40);
  heading("PAYMENT");
  paragraph(PAYMENT_TERMS);
  y -= 12;

  // How to accept. No bank details: those go on the invoice.
  const acceptLines = [
    issuer.phone
      ? `Reply to this email, or call or text ${issuer.phone}.`
      : "Reply to this email to accept.",
    revision.validUntil
      ? `Quote ${aggregate.number}, valid until ${longDate(revision.validUntil)}.`
      : `Quote ${aggregate.number}.`,
  ].flatMap((line) => wrap(line, RIGHT - LEFT - 24, 9));
  const panelHeight = 34 + acceptLines.length * 12 + 40;
  ensure(panelHeight + 4);
  const panelTop = y + 4;
  fillRect(page, LEFT, panelTop - panelHeight, RIGHT - LEFT, panelHeight, PANEL);
  strokeRect(page, LEFT, panelTop - panelHeight, RIGHT - LEFT, panelHeight, RULE, 0.5);
  y = panelTop - 18;
  drawText(page, "TO ACCEPT THIS QUOTE", LEFT + 12, y, 10, "F2", ORANGE);
  y -= 16;
  for (const line of acceptLines) {
    drawText(page, line, LEFT + 12, y, 9);
    y -= 12;
  }
  const signY = panelTop - panelHeight + 18;
  const half = (RIGHT - LEFT - 36) / 2;
  drawLine(page, LEFT + 12, signY, LEFT + 12 + half, signY, MUTED);
  drawLine(page, RIGHT - 12 - half, signY, RIGHT - 12, signY, MUTED);
  drawText(page, "Name & signature", LEFT + 12, signY - 10, 7.5, "F1", MUTED);
  drawText(page, "Date", RIGHT - 12 - half, signY - 10, 7.5, "F1", MUTED);
  y = panelTop - panelHeight - 18;

  paragraph(
    revision.termsIncluded
      ? `${PRICE_TERMS} Terms and conditions form part of this quote.`
      : PRICE_TERMS,
    8,
    MUTED,
  );

  return pages;
}

function serializePdf(pages: Page[], input: QuotePdfRenderInput): Uint8Array {
  const fingerprint = input.snapshot.revision.fingerprint!;
  const pageCount = pages.length;
  const objects: string[] = [];
  const pageObjectIds = pages.map((_, index) => 5 + index * 2);
  const contentObjectIds = pages.map((_, index) => 6 + index * 2);
  const infoObjectId = 5 + pages.length * 2;

  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index]!;
    const pageNumber = index + 1;
    page.commands.push(`% ${fingerprint}`);
    page.commands.push(`% Page ${pageNumber} of ${pageCount}`);
    fillRect(page, 0, 0, A4_WIDTH, 44, INK);
    fillRect(page, 0, 44, A4_WIDTH, 2, ORANGE);
    drawRight(page, `Page ${pageNumber} of ${pageCount}`, RIGHT, 24, 7.5, "F1", WHITE);
    drawText(page, fingerprint, LEFT, 12, 5.5, "F1", HEADER_MUTED);
    const stream = `${page.commands.join("\n")}\n`;
    objects[pageObjectIds[index]!] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH} ${A4_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjectIds[index]} 0 R >>`;
    objects[contentObjectIds[index]!] =
      `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream`;
  }

  objects[infoObjectId] =
    `<< /Title ${textHex(`Quote ${input.snapshot.aggregate.number}`)} /Author ${textHex(
      input.issuer.name,
    )} /Creator ${textHex("Jarvis")} /Producer ${textHex(
      "Jarvis deterministic quote PDF v1",
    )} /CreationDate ${textHex(pdfDate(input.generatedAt))} >>`;

  const chunks: string[] = ["%PDF-1.7\n%\xE2\xE3\xCF\xD3\n"];
  const offsets = [0];
  let offset = Buffer.byteLength(chunks[0]!, "latin1");
  for (let id = 1; id <= infoObjectId; id += 1) {
    const object = `${id} 0 obj\n${objects[id]}\nendobj\n`;
    offsets[id] = offset;
    chunks.push(object);
    offset += Buffer.byteLength(object, "latin1");
  }
  const xrefOffset = offset;
  chunks.push(`xref\n0 ${infoObjectId + 1}\n`);
  chunks.push("0000000000 65535 f \n");
  for (let id = 1; id <= infoObjectId; id += 1) {
    chunks.push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  }
  const documentId = fingerprint.slice(-64, -32).toUpperCase();
  chunks.push(
    `trailer\n<< /Size ${infoObjectId + 1} /Root 1 0 R /Info ${infoObjectId} 0 R /ID [<${documentId}><${documentId}>] >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  return Uint8Array.from(Buffer.from(chunks.join(""), "latin1"));
}

export function renderFinalizedQuotePdf(input: QuotePdfRenderInput): QuotePdfArtifact {
  validateSnapshot(input.snapshot);
  validateParty(input.issuer);
  validateParty(input.client);
  pdfDate(input.generatedAt);
  const pages = buildPages(input);
  const bytes = serializePdf(pages, input);
  if (bytes.byteLength > MAX_OUTPUT_BYTES) fail("quote-pdf-output-too-large");
  const digest = createHash("sha256").update(bytes).digest("hex");
  return {
    bytes,
    byteLength: bytes.byteLength,
    digest: `quote-pdf:v1:sha256:${digest}`,
    filename: `Quote-${safeFilenameToken(input.snapshot.aggregate.number)}-R${input.snapshot.revision.revision}.pdf`,
    mediaType: "application/pdf",
  };
}
