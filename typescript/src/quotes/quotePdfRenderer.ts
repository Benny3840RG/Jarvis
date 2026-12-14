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

/** Bank details printed on the quote so the client can pay the deposit. */
export type QuotePdfPaymentDetails = {
  accountName: string;
  bsb: string;
  accountNumber: string;
  payId?: string;
};

export type QuotePdfRenderInput = {
  snapshot: QuoteSnapshot;
  issuer: QuotePdfParty;
  client: QuotePdfParty;
  generatedAt: string;
  /** Omitted: the quote says payment details are sent when the client accepts. */
  payment?: QuotePdfPaymentDetails;
  /** A short line under the business name in the header, e.g. a slogan. */
  tagline?: string;
  /**
   * IANA timezone for the issue date. Defaults to the business timezone,
   * Australia/Melbourne, so a quote finalised early in the morning is not
   * dated the previous (UTC) day.
   */
  timeZone?: string;
};

/** The business timezone (BusinessSettings.timezone). */
export const QUOTE_PDF_DEFAULT_TIME_ZONE = "Australia/Melbourne";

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

/** F1 Helvetica, F2 Helvetica-Bold, F3 Helvetica-Oblique (the tagline). */
type FontName = "F1" | "F2" | "F3";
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

const PAYMENT_ENV = {
  accountName: "JARVIS_QUOTE_BANK_ACCOUNT_NAME",
  bsb: "JARVIS_QUOTE_BANK_BSB",
  accountNumber: "JARVIS_QUOTE_BANK_ACCOUNT_NUMBER",
  payId: "JARVIS_QUOTE_PAYID",
} as const;

/**
 * Bank details for quotes come from server settings, never from the repository
 * (it is public). None set: no bank details are printed. Some but not all of
 * name, BSB and account number set: fail, so a half-configured server never
 * prints partial bank details.
 */
export function quotePaymentDetailsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): QuotePdfPaymentDetails | undefined {
  const read = (key: string): string | undefined => env[key]?.trim() || undefined;
  const accountName = read(PAYMENT_ENV.accountName);
  const bsb = read(PAYMENT_ENV.bsb);
  const accountNumber = read(PAYMENT_ENV.accountNumber);
  const payId = read(PAYMENT_ENV.payId);
  if (!accountName && !bsb && !accountNumber && !payId) return undefined;
  if (!accountName || !bsb || !accountNumber) fail("quote-pdf-payment-config-incomplete");
  return { accountName, bsb, accountNumber, ...(payId ? { payId } : {}) };
}

/** The header tagline from `JARVIS_QUOTE_TAGLINE`; unset or blank means none. */
export function quoteTaglineFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const value = env.JARVIS_QUOTE_TAGLINE?.trim();
  if (!value) return undefined;
  validateTagline(value);
  return value;
}

/** YYYY-MM-DD of an instant in the given IANA timezone. */
function localDate(instant: number, timeZone: string): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(instant));
  } catch {
    fail("quote-pdf-timezone-invalid");
  }
  const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function validateTagline(value: string): void {
  if (value.trim() === "" || value.length > 100 || !printable(value)) {
    fail("quote-pdf-tagline-invalid");
  }
}

/** 4 to 19 digits; single spaces may separate digit groups but not start or end it. */
function isAccountNumber(value: string): boolean {
  return /^\d+(?: \d+)*$/u.test(value) && /^\d{4,19}$/u.test(value.replaceAll(" ", ""));
}

function validatePayment(payment: QuotePdfPaymentDetails | undefined): void {
  if (payment === undefined) return;
  const valid =
    typeof payment.accountName === "string" &&
    payment.accountName.trim().length > 0 &&
    payment.accountName.length <= 80 &&
    /^\d{3}-?\d{3}$/u.test(payment.bsb) &&
    isAccountNumber(payment.accountNumber) &&
    (payment.payId === undefined || (payment.payId.trim() !== "" && payment.payId.length <= 80));
  if (!valid) fail("quote-pdf-payment-invalid");
  if (
    !printable(payment.accountName) ||
    (payment.payId !== undefined && !printable(payment.payId))
  ) {
    fail("quote-pdf-payment-invalid");
  }
}

/** Bank values report their own error code, not the generic content one. */
function printable(value: string): boolean {
  try {
    windows1252Bytes(value);
    return true;
  } catch (error) {
    if (error instanceof QuotePdfError) return false;
    throw error;
  }
}

/** Owner decision, 7 Dec 2026: a 30% deposit on acceptance, balance on completion. */
const DEPOSIT_RATE = 0.3;

/** Splits a total into the 30% deposit and the balance; the two add up to the total exactly. */
export function quoteDepositSplit(total: number): { deposit: number; balance: number } {
  const deposit = roundMoney(total * DEPOSIT_RATE);
  return { deposit, balance: roundMoney(total - deposit) };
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
const MUTED: Rgb = [0.4, 0.4, 0.4];
const HEADER_MUTED: Rgb = [0.72, 0.72, 0.72];
const RULE: Rgb = [0.86, 0.86, 0.86];
const PANEL: Rgb = [0.965, 0.965, 0.965];
const TABLE_HEAD: Rgb = [0.945, 0.945, 0.945];
const HIGHLIGHT: Rgb = [0.996, 0.937, 0.886];

const LEFT = 48;
const RIGHT = 547;
const WIDTH = RIGHT - LEFT;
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

function rgb(colour: Rgb): string {
  return colour.map((part) => part.toFixed(3)).join(" ");
}

/** Width in points, including any letter spacing (`tracking`, in points per character). */
function textWidth(value: string, size: number, font: FontName = "F1", tracking = 0): number {
  // Helvetica-Oblique has the same widths as Helvetica.
  const widths = font === "F2" ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  let total = 0;
  let count = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    total += code >= 32 && code <= 126 ? widths[code - 32]! : 1000;
    count += 1;
  }
  return (total * size) / 1000 + tracking * Math.max(0, count - 1);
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
  tracking = 0,
): void {
  page.commands.push(
    `BT ${rgb(colour)} rg ${tracking.toFixed(2)} Tc /${font} ${size.toFixed(2)} Tf 1 0 0 1 ${x.toFixed(
      2,
    )} ${y.toFixed(2)} Tm ${textHex(value)} Tj ET`,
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
  tracking = 0,
): void {
  drawText(
    page,
    value,
    right - textWidth(value, size, font, tracking),
    y,
    size,
    font,
    colour,
    tracking,
  );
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

/** A small spaced-capitals label with an orange marker, as on the owner's invoice. */
function drawLabel(page: Page, value: string, x: number, y: number, colour: Rgb = INK): void {
  fillRect(page, x, y - 1, 2.2, 8, ORANGE);
  drawText(page, value, x + 7, y, 7.5, "F2", colour, 1.1);
}

/** `2026-08-28` → `28 August 2026`; any other text is shown as written. */
/** A real calendar date in YYYY-MM-DD form as a UTC timestamp; impossible dates are rejected. */
function calendarDate(
  value: string,
): { time: number; year: number; month: number; day: number } | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  // Date.UTC rolls 2026-02-31 over to 3 March; a real date survives the round trip.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return { time, year, month, day };
}

/** Whole days from one YYYY-MM-DD date to another, or undefined if either is not a real date. */
function daysBetween(from: string, to: string): number | undefined {
  const start = calendarDate(from);
  const end = calendarDate(to);
  return start === undefined || end === undefined
    ? undefined
    : (end.time - start.time) / 86_400_000;
}

/** "28 July 2026"; anything that is not a real date is shown exactly as written. */
function longDate(value: string): string {
  const date = calendarDate(value);
  if (!date) return value;
  return `${date.day} ${MONTHS[date.month - 1]!} ${date.year}`;
}

/** The issuer line in the footer of every page: name, ABN, phone, email and address. */
function footerLines(issuer: QuotePdfParty): string[] {
  const parts = [
    issuer.name,
    ...(issuer.abn ? [`ABN ${issuer.abn}`] : []),
    ...(issuer.phone ? [`Ph ${issuer.phone}`] : []),
    ...(issuer.email ? [issuer.email] : []),
    ...(issuer.addressLines ?? []),
  ];
  return wrap(parts.join(" | "), 380, 7);
}

/** Footer geometry: it grows upwards from the page edge so it never leaves the page. */
function footerLayout(issuer: QuotePdfParty): { lines: string[]; firstY: number; ruleY: number } {
  const lines = footerLines(issuer);
  const firstY = 30 + (lines.length - 1) * 9;
  return { lines, firstY, ruleY: firstY + 14 };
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
  // Content stops above the footer, which grows only for very long issuer details.
  const contentBottom = footerLayout(issuer).ruleY + 18;
  const reference = `Quote ${aggregate.number}`;
  const timeZone = input.timeZone ?? QUOTE_PDF_DEFAULT_TIME_ZONE;
  const { deposit, balance } = quoteDepositSplit(revision.total);

  const fullHeader = (): void => {
    const nameLines = wrap(issuer.name.toUpperCase(), 290, 19, "F2");
    const taglineLines = input.tagline ? wrap(input.tagline, 290, 10, "F3") : [];
    const issueDate = localDate(revision.finalizedAt ?? revision.updatedAt, timeZone);
    // Validity as a number of days (owner feedback, 10 Dec 2026); a date that is not
    // after the issue date is shown as the date itself.
    const validDays = revision.validUntil ? daysBetween(issueDate, revision.validUntil) : undefined;
    const details: [string, string][] = [
      ["Quote No.", aggregate.number],
      ["Issue date", longDate(issueDate)],
      ...(revision.validUntil
        ? ([
            validDays !== undefined && validDays > 0
              ? ["Valid for", `${validDays} ${validDays === 1 ? "day" : "days"}`]
              : ["Valid until", longDate(revision.validUntil)],
          ] as [string, string][])
        : []),
      ...(revision.revision > 1
        ? ([["Revision", String(revision.revision)]] as [string, string][])
        : []),
    ];
    // Long values wrap under their label; nothing is cut off.
    let detailsY = 776;
    const rows = details.map(([label, value]) => {
      const lines = wrap(value, 150, 9, "F2");
      const row = { label, lines, y: detailsY };
      detailsY -= 13 * lines.length;
      return row;
    });
    // The name, a short orange rule, then the tagline in italics.
    const nameBottom = 806 - (nameLines.length - 1) * 22;
    const taglineTop = nameBottom - 24;
    const brandBottom =
      taglineLines.length > 0 ? taglineTop - (taglineLines.length - 1) * 13 : nameBottom - 8;
    const bottom = Math.min(742, brandBottom - 16, detailsY - 4);
    fillRect(page, 0, bottom, A4_WIDTH, A4_HEIGHT - bottom, INK);
    fillRect(page, 0, bottom - 3, A4_WIDTH, 3, ORANGE);
    nameLines.forEach((line, index) =>
      drawText(page, line, LEFT, 806 - index * 22, 19, "F2", WHITE, 0.6),
    );
    if (taglineLines.length > 0) {
      fillRect(page, LEFT, nameBottom - 11, 34, 2.5, ORANGE);
      taglineLines.forEach((line, index) =>
        drawText(page, line, LEFT, taglineTop - index * 13, 10, "F3", HEADER_MUTED),
      );
    }
    drawRight(page, "QUOTE", RIGHT, 800, 20, "F2", WHITE, 3);
    for (const row of rows) {
      row.lines.forEach((line, index) => {
        const lineY = row.y - index * 13;
        drawRight(page, line, RIGHT, lineY, 9, "F2", WHITE);
        if (index === 0) {
          drawRight(
            page,
            row.label,
            RIGHT - textWidth(line, 9, "F2") - 8,
            lineY,
            8.5,
            "F1",
            HEADER_MUTED,
          );
        }
      });
    }
    y = bottom - 3 - 22;
  };

  const continuationHeader = (): void => {
    const nameLines = wrap(issuer.name.toUpperCase(), 250, 11, "F2");
    const labelLines = wrap(`QUOTE ${aggregate.number} (CONTINUED)`, 240, 8.5, "F2");
    const bottom = Math.min(
      798,
      816 - (nameLines.length - 1) * 13 - 14,
      816 - (labelLines.length - 1) * 11 - 14,
    );
    fillRect(page, 0, bottom, A4_WIDTH, A4_HEIGHT - bottom, INK);
    fillRect(page, 0, bottom - 3, A4_WIDTH, 3, ORANGE);
    nameLines.forEach((line, index) =>
      drawText(page, line, LEFT, 816 - index * 13, 11, "F2", WHITE, 0.4),
    );
    labelLines.forEach((line, index) =>
      drawRight(page, line, RIGHT, 816 - index * 11, 8.5, "F2", HEADER_MUTED, 0.8),
    );
    y = bottom - 3 - 26;
  };

  const startPage = (): void => {
    page = { commands: [] };
    pages.push(page);
    if (pages.length === 1) fullHeader();
    else continuationHeader();
  };

  const ensure = (height: number): boolean => {
    if (y - height >= contentBottom) return false;
    startPage();
    return true;
  };

  startPage();

  // Prepared for / address, in a light panel.
  const half = (WIDTH - 28 - 20) / 2;
  const clientContact = [client.email, client.phone].filter(Boolean).join("  ·  ");
  const forLines = [
    ...wrap(client.name, half, 11, "F2").map((text) => ({ text, size: 11, font: "F2" as const })),
    ...(clientContact ? wrap(clientContact, half, 8.5) : []).map((text) => ({
      text,
      size: 8.5,
      font: "F1" as const,
    })),
  ];
  const addressLines = (client.addressLines ?? []).flatMap((line) => wrap(line, half, 10, "F2"));
  const panelRows = Math.max(forLines.length, addressLines.length);
  // Draw as many rows as fit, then continue in a new panel on the next page: a very
  // long name or address can be taller than a page.
  let fromRow = 0;
  let panelTop: number;
  let panelHeight: number;
  while (fromRow < panelRows) {
    const fit = (): number => Math.floor((y + 6 - 40 - contentBottom) / 13);
    if (fit() < Math.min(panelRows - fromRow, 3)) startPage();
    const rows = Math.min(panelRows - fromRow, Math.max(1, fit()));
    panelHeight = 34 + rows * 13 + 6;
    panelTop = y + 6;
    fillRect(page, LEFT, panelTop - panelHeight, WIDTH, panelHeight, PANEL);
    strokeRect(page, LEFT, panelTop - panelHeight, WIDTH, panelHeight, RULE, 0.5);
    drawLabel(page, "PREPARED FOR", LEFT + 14, panelTop - 18);
    forLines
      .slice(fromRow, fromRow + rows)
      .forEach((line, index) =>
        drawText(
          page,
          line.text,
          LEFT + 14,
          panelTop - 36 - index * 13,
          line.size,
          line.font,
          line.font === "F2" ? INK : MUTED,
        ),
      );
    if (addressLines.length > 0) {
      const x = LEFT + 14 + half + 20;
      drawLine(page, x - 10, panelTop - 12, x - 10, panelTop - panelHeight + 12, RULE);
      drawLabel(page, "ADDRESS", x, panelTop - 18);
      addressLines
        .slice(fromRow, fromRow + rows)
        .forEach((line, index) => drawText(page, line, x, panelTop - 36 - index * 13, 10, "F2"));
    }
    fromRow += rows;
    y = panelTop - panelHeight - 24;
  }

  // Bulleted sections and bands (a left column beside a fixed box on the right).
  const leftWidth = 258;
  const rightX = LEFT + leftWidth + 22;
  const rightWidth = RIGHT - rightX;
  const BULLET_LINE = 13;
  const BAND_GAP = 24;
  type Section = { label: string; bullets: string[][] };
  const bullets = (lines: string[], width = leftWidth): string[][] =>
    lines.map((line) => wrap(line, width - 12, 9));
  const sectionHeight = (section: Section): number =>
    22 + section.bullets.reduce((sum, bullet) => sum + bullet.length * BULLET_LINE + 5, 0);

  /**
   * Draws one band: a fixed-height box on the right, and on the left sections that
   * continue line by line onto new pages when they are taller than the space left.
   */
  const band = (
    sections: Section[],
    rightHeight: number,
    drawRightColumn: (top: number) => void,
  ): void => {
    const leftHeight = sections.reduce(
      (sum, section, index) => sum + sectionHeight(section) + (index > 0 ? 18 : 0),
      0,
    );
    // Start on a new page only if the band would fit there.
    ensure(Math.max(rightHeight, Math.min(leftHeight, y - contentBottom + 1)));
    const top = y;
    const bandPage = page;
    drawRightColumn(top);
    let leftY = top - 6;
    const roomFor = (height: number): void => {
      if (leftY - height >= contentBottom) return;
      startPage();
      leftY = y - 6;
    };
    sections.forEach((section, sectionIndex) => {
      if (sectionIndex > 0) leftY -= 18;
      // A label never ends a page on its own.
      roomFor(22 + BULLET_LINE);
      drawLabel(page, section.label, LEFT, leftY);
      leftY -= 22;
      for (const bullet of section.bullets) {
        bullet.forEach((line, index) => {
          roomFor(BULLET_LINE);
          if (index === 0) fillRect(page, LEFT + 1, leftY + 2.5, 3, 3, INK);
          drawText(page, line, LEFT + 12, leftY, 9);
          leftY -= BULLET_LINE;
        });
        leftY -= 5;
      }
    });
    const leftBottom = leftY + 6;
    y = (page === bandPage ? Math.min(leftBottom, top - rightHeight) : leftBottom) - BAND_GAP;
  };

  // Quote notes, full width above the line items (owner feedback, 10 Dec 2026).
  const noteLines = (revision.notes ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/^[-•*]\s*/u, ""))
    .filter(Boolean);
  if (noteLines.length > 0) {
    band([{ label: "QUOTE NOTES", bullets: bullets(noteLines, WIDTH) }], 0, () => undefined);
  }

  // Line items, priced ex GST.
  const tableHeader = (): void => {
    fillRect(page, LEFT, y - 22, WIDTH, 22, TABLE_HEAD);
    fillRect(page, LEFT, y - 1, WIDTH, 1, INK);
    drawText(page, "#", LEFT + 8, y - 14, 7.5, "F2", INK, 1);
    drawText(page, "DESCRIPTION", LEFT + 34, y - 14, 7.5, "F2", INK, 1);
    drawRight(page, "QTY", 330, y - 14, 7.5, "F2", INK, 1);
    drawRight(page, "UNIT PRICE (EX GST)", 440, y - 14, 7.5, "F2", INK, 1);
    drawRight(page, "AMOUNT (EX GST)", RIGHT - 8, y - 14, 7.5, "F2", INK, 1);
    y -= 22;
  };
  ensure(70);
  tableHeader();
  revision.lineItems.forEach((item, index) => {
    const descriptionLines = wrap(item.description, 222, 9.5, "F2");
    const rowHeight = descriptionLines.length * 12 + 16;
    if (ensure(rowHeight)) tableHeader();
    const baseline = y - 17;
    drawText(page, String(index + 1).padStart(2, "0"), LEFT + 8, baseline, 9, "F1", MUTED);
    descriptionLines.forEach((line, lineIndex) =>
      drawText(page, line, LEFT + 34, baseline - lineIndex * 12, 9.5, "F2"),
    );
    drawRight(page, String(item.quantity), 330, baseline, 9);
    drawRight(page, money(item.unitPrice), 440, baseline, 9);
    drawRight(
      page,
      money(roundMoney(item.quantity * item.unitPrice)),
      RIGHT - 8,
      baseline,
      9,
      "F2",
    );
    y -= rowHeight;
    drawLine(page, LEFT, y, RIGHT, y);
  });
  y -= 28;

  // Payment terms on the left; totals and, below them, bank transfer details on the right.
  // Owner decisions, 7 Dec 2026: 30% deposit, balance on completion, no staged payments.
  const terms: Section = {
    label: "PAYMENT TERMS",
    bullets: bullets([
      `A 30% deposit of ${money(deposit)} is payable to accept this quote.`,
      `The balance of ${money(balance)} is due on completion of the works.`,
      input.payment
        ? `Please use ${reference} as your payment reference.`
        : "Payment details are sent when you accept.",
      "Any work outside this quote is priced separately before it starts.",
      ...(revision.termsIncluded ? ["Our terms and conditions form part of this quote."] : []),
    ]),
  };
  type Row = { label: string; value: string };
  const bankRows: Row[] = input.payment
    ? [
        { label: "Account name", value: input.payment.accountName },
        { label: "BSB", value: input.payment.bsb },
        { label: "Account number", value: input.payment.accountNumber },
        ...(input.payment.payId ? [{ label: "PayID", value: input.payment.payId }] : []),
        { label: "Payment reference", value: reference },
      ]
    : [];
  const valueWidth = (row: Row): number => rightWidth - 28 - textWidth(row.label, 8, "F2") - 12;
  const bankLines = bankRows.map((row) => wrap(row.value, valueWidth(row), 9, "F2"));
  const bankHeight = input.payment
    ? 34 + bankLines.reduce((sum, lines) => sum + lines.length * 11 + 9, 0) + 4
    : 0;
  // Accepting the quote: an invitation, not an order, beside the payment details
  // (owner feedback, 10 Dec 2026). No signature lines: acceptance is by reply.
  // Without bank details the acceptance box spans the page.
  const acceptWidth = input.payment ? leftWidth : WIDTH;
  const acceptTextWidth = acceptWidth - 28;
  // Paying the deposit is the acceptance (owner idea, 10 Dec 2026). A text is promised
  // only when there is a client number to send it to.
  const acceptText = wrap(
    [
      "Thank you for the opportunity to quote on this work.",
      `Paying the deposit of ${money(deposit)} confirms your acceptance of this quote.`,
      ...(input.payment
        ? []
        : [
            `For the payment details, just reply to this email${issuer.phone ? ` or text ${issuer.phone}` : ""} and we'll send them through.`,
          ]),
      `Once it's received, ${client.phone ? "we'll text you" : "we'll be in touch"} to confirm and give you an approximate start date.`,
    ].join(" "),
    acceptTextWidth,
    9.5,
  );
  // Fits its text: 39pt to the first line, then 14pt below the last (owner feedback,
  // 10 Dec 2026: no empty gap).
  const acceptHeight = 39 + (acceptText.length - 1) * 13.5 + 14;
  /** A box with an orange top rule and a label, shared by both boxes so their tops line up. */
  const labelledBox = (x: number, top: number, width: number, height: number, label: string) => {
    strokeRect(page, x, top - height, width, height, RULE, 0.5);
    fillRect(page, x, top - 2, width, 2, ORANGE);
    drawLabel(page, label, x + 14, top - 19);
  };
  const drawAccept = (top: number, height: number): void => {
    labelledBox(LEFT, top, acceptWidth, height, "ACCEPTING THIS QUOTE");
    let lineY = top - 39;
    for (const line of acceptText) {
      drawText(page, line, LEFT + 14, lineY, 9.5);
      lineY -= 13.5;
    }
  };
  const totalsHeight = 26 * 2 + 36;
  const drawTotals = (top: number): void => {
    strokeRect(page, rightX, top - totalsHeight, rightWidth, totalsHeight, RULE, 0.5);
    [
      ["Subtotal (ex GST)", money(revision.subtotal)],
      [`GST (${((revision.taxRate ?? 0) * 100).toFixed(0)}%)`, money(revision.tax)],
    ].forEach(([label, value], index) => {
      const rowY = top - 17 - index * 26;
      drawText(page, label!, rightX + 14, rowY, 9, "F1", MUTED);
      drawRight(page, value!, RIGHT - 14, rowY, 9, "F2");
      if (index === 0) drawLine(page, rightX, top - 26, RIGHT, top - 26);
    });
    const totalTop = top - 52;
    // Styled like the highlighted payment reference: light orange with an orange
    // border (owner feedback, 10 Dec 2026).
    fillRect(page, rightX, totalTop - 36, rightWidth, 36, HIGHLIGHT);
    strokeRect(page, rightX, totalTop - 36, rightWidth, 36, ORANGE, 1);
    drawText(page, "TOTAL (INC GST)", rightX + 14, totalTop - 22, 8.5, "F2", INK, 1.1);
    drawRight(page, money(revision.total), RIGHT - 14, totalTop - 24, 15, "F2", INK);
  };
  band([terms], totalsHeight, drawTotals);

  // Acceptance and bank transfer details: one row with the tops aligned. Each
  // box fits its own content, so the bottoms differ (owner feedback, 10 Dec 2026).
  const boxRowHeight = Math.max(acceptHeight, bankHeight);
  ensure(boxRowHeight + 4);
  {
    const top = y;
    const height = boxRowHeight;
    // Tops line up; each box is as tall as its own content.
    drawAccept(top, acceptHeight);
    if (input.payment) {
      labelledBox(rightX, top, rightWidth, bankHeight, "BANK TRANSFER DETAILS");
      let rowY = top - 39;
      bankRows.forEach((row, index) => {
        const lines = bankLines[index]!;
        const isReference = index === bankRows.length - 1;
        drawText(page, row.label, rightX + 14, rowY, 8, "F2", MUTED);
        const valueRight = isReference ? RIGHT - 20 : RIGHT - 14;
        if (isReference) {
          // Highlight the reference, as on the owner's invoice.
          const boxWidth = Math.max(...lines.map((line) => textWidth(line, 9, "F2"))) + 12;
          const boxTop = rowY + 9.5;
          const boxHeight = lines.length * 11 + 3;
          fillRect(page, RIGHT - 14 - boxWidth, boxTop - boxHeight, boxWidth, boxHeight, HIGHLIGHT);
          strokeRect(
            page,
            RIGHT - 14 - boxWidth,
            boxTop - boxHeight,
            boxWidth,
            boxHeight,
            ORANGE,
            0.5,
          );
        }
        lines.forEach((line, lineIndex) =>
          drawRight(page, line, valueRight, rowY - lineIndex * 11, 9, "F2"),
        );
        rowY -= lines.length * 11 + 9;
      });
    }
    y = top - height - 16;
  }

  return pages;
}

function serializePdf(pages: Page[], input: QuotePdfRenderInput): Uint8Array {
  const fingerprint = input.snapshot.revision.fingerprint!;
  const pageCount = pages.length;
  const objects: string[] = [];
  const pageObjectIds = pages.map((_, index) => 6 + index * 2);
  const contentObjectIds = pages.map((_, index) => 7 + index * 2);
  const infoObjectId = 6 + pages.length * 2;

  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  objects[5] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>";

  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index]!;
    const pageNumber = index + 1;
    page.commands.push(`% ${fingerprint}`);
    page.commands.push(`% Page ${pageNumber} of ${pageCount}`);
    // Footer: the issuer's details, the page number, and a short revision reference.
    // The full fingerprint is in the comment above and the document ID.
    const footer = footerLayout(input.issuer);
    drawLine(page, LEFT, footer.ruleY, RIGHT, footer.ruleY);
    footer.lines.forEach((line, lineIndex) =>
      drawText(page, line, LEFT, footer.firstY - lineIndex * 9, 7, "F1", MUTED),
    );
    drawRight(page, `Page ${pageNumber} of ${pageCount}`, RIGHT, footer.firstY, 7, "F2");
    drawRight(
      page,
      `Ref ${fingerprint.slice(-12)}`,
      RIGHT,
      footer.firstY - 9,
      6,
      "F1",
      HEADER_MUTED,
    );
    const stream = `${page.commands.join("\n")}\n`;
    objects[pageObjectIds[index]!] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH} ${A4_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${contentObjectIds[index]} 0 R >>`;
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
  validatePayment(input.payment);
  if (input.tagline !== undefined) validateTagline(input.tagline);
  localDate(0, input.timeZone ?? QUOTE_PDF_DEFAULT_TIME_ZONE);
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
