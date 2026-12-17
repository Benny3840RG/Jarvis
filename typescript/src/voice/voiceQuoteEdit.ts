/**
 * NOLAN voice — the quote records behind "on quote 1042 allow eight hours …" (#973).
 *
 * `AuthoritativeVoiceQuoteEditSource` finds the one open quote the owner named
 * (by number, matched like "I sent quote 1042", or by a client or job name
 * that matches exactly one open quote) and reads its current revision. It is
 * read-only.
 *
 * `writeQuoteLabour` is the save that runs after "Nolan confirm". It re-reads
 * the quote and refuses if anything the read-back relied on has changed. A
 * draft revision is edited with `updateDraft`; a finalized revision is never
 * edited: `createRevisionFromFinalized` (the `forkFinalizedQuote` mutation)
 * makes a new draft revision first, and the edit goes on that. Nothing is sent.
 */

import type { ClientStore } from "../clients/client.js";
import type { ProjectStore } from "../projects/project.js";
import type { QuoteRevisionLineItem, QuoteSnapshot } from "../quotes/quoteLifecycle.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import { completionMatchRank, quoteNumberMatches } from "./voiceCompletion.js";
import { isLabourLine, type EditableQuote } from "./voiceQuoteLabour.js";

export const VOICE_QUOTE_EDIT_UNAVAILABLE_REASON =
  "Changing a quote by voice is unavailable: the quote register is not connected.";
export const VOICE_QUOTE_EDIT_RECORDS_REASON =
  "I can't read the quotes right now, so nothing changed.";

export type VoiceQuoteEditFind =
  | Readonly<{ status: "found"; quote: EditableQuote }>
  | Readonly<{ status: "unresolved"; reason: string }>;

export interface VoiceQuoteEditSource {
  /** The one open quote a spoken number, client name or job name names. */
  find(reference: string): Promise<VoiceQuoteEditFind>;
  /** The current revision of an open quote, or null when it is gone or answered. */
  get(quoteId: string): Promise<EditableQuote | null>;
}

function editable(snapshot: QuoteSnapshot): EditableQuote {
  const { aggregate, revision } = snapshot;
  return {
    quoteId: aggregate.quoteId,
    number: aggregate.number,
    revision: revision.revision,
    revisionVersion: revision.revisionVersion,
    status: revision.status,
    lineItems: revision.lineItems.map((item) => ({ ...item })),
    ...(revision.taxRate === undefined ? {} : { taxRate: revision.taxRate }),
  };
}

export class AuthoritativeVoiceQuoteEditSource implements VoiceQuoteEditSource {
  readonly #quotes: Pick<QuoteRepository, "listQuotes" | "getQuote">;
  readonly #clients: Pick<ClientStore, "get"> | undefined;
  readonly #projects: Pick<ProjectStore, "get"> | undefined;

  constructor(sources: {
    quotes: Pick<QuoteRepository, "listQuotes" | "getQuote">;
    clients?: Pick<ClientStore, "get">;
    projects?: Pick<ProjectStore, "get">;
  }) {
    this.#quotes = sources.quotes;
    this.#clients = sources.clients;
    this.#projects = sources.projects;
  }

  async find(reference: string): Promise<VoiceQuoteEditFind> {
    let rows;
    try {
      rows = await this.#quotes.listQuotes({ commercialStatus: "open" });
    } catch {
      return { status: "unresolved", reason: VOICE_QUOTE_EDIT_RECORDS_REASON };
    }
    const byNumber = quoteNumberMatches(rows, reference);
    let matches = byNumber;
    if (matches === undefined) {
      // No digits spoken: a client or job name must name exactly one open quote.
      let best = 0;
      matches = [];
      for (const row of rows) {
        const names: string[] = [];
        try {
          const client = await this.#clients?.get(row.clientId);
          if (client?.name) names.push(client.name);
          const project = row.projectId ? await this.#projects?.get(row.projectId) : null;
          if (project?.title) names.push(project.title);
        } catch {
          return { status: "unresolved", reason: VOICE_QUOTE_EDIT_RECORDS_REASON };
        }
        const rank = Math.max(0, ...names.map((name) => completionMatchRank(reference, name)));
        if (rank === 0 || rank < best) continue;
        if (rank > best) {
          best = rank;
          matches = [];
        }
        matches.push(row);
      }
    }
    const what = byNumber === undefined ? `“${reference}”` : reference;
    if (matches.length === 0) {
      return {
        status: "unresolved",
        reason: `I can't find an open quote for ${what}. Which quote?`,
      };
    }
    if (matches.length > 1) {
      return {
        status: "unresolved",
        reason: `${matches.length} open quotes match ${what}. Which one?`,
      };
    }
    const quote = await this.get((matches[0] as { quoteId: string }).quoteId).catch(() => null);
    if (!quote) return { status: "unresolved", reason: VOICE_QUOTE_EDIT_RECORDS_REASON };
    return { status: "found", quote };
  }

  async get(quoteId: string): Promise<EditableQuote | null> {
    const snapshot = await this.#quotes.getQuote(quoteId);
    if (!snapshot || snapshot.aggregate.commercialStatus !== "open") return null;
    return editable(snapshot);
  }
}

/** The arguments `safeWriteArguments` validated from the confirmed capture. */
export type QuoteLabourWriteArguments = Readonly<{
  quoteId: string;
  revision: number;
  /** The revision version the read-back was worded from; any change since refuses the save. */
  revisionVersion: number;
  hours: number;
  rateCents: number;
  fork: boolean;
  line?: number;
  before?: Readonly<{ hours: number; rateCents: number }>;
}>;

export type QuoteLabourStore = Pick<QuoteRepository, "getQuote"> &
  Partial<Pick<QuoteRepository, "updateDraft" | "createRevisionFromFinalized">>;

export type QuoteLabourWrite =
  | Readonly<{ status: "saved"; reverse: () => Promise<boolean> }>
  | Readonly<{ status: "refused"; reason: string }>;

function sameLine(a: QuoteRevisionLineItem, hours: number, rateCents: number): boolean {
  return (
    Math.round(a.quantity * 100) === Math.round(hours * 100) &&
    Math.round(a.unitPrice * 100) === rateCents
  );
}

export async function writeQuoteLabour(
  store: QuoteLabourStore | undefined,
  args: QuoteLabourWriteArguments,
): Promise<QuoteLabourWrite> {
  if (!store?.updateDraft || !store.createRevisionFromFinalized) {
    return { status: "refused", reason: VOICE_QUOTE_EDIT_UNAVAILABLE_REASON };
  }
  const updateDraft = store.updateDraft.bind(store);
  let current: QuoteSnapshot | null;
  try {
    current = await store.getQuote(args.quoteId);
  } catch {
    return { status: "refused", reason: VOICE_QUOTE_EDIT_RECORDS_REASON };
  }
  if (!current) return { status: "refused", reason: "I couldn't find that quote any more." };
  const { aggregate, revision } = current;
  const stale: QuoteLabourWrite = {
    status: "refused",
    reason: `Quote ${aggregate.number} changed since I read it back, so nothing was saved. Say it again.`,
  };
  if (
    revision.revision !== args.revision ||
    revision.revisionVersion !== args.revisionVersion ||
    aggregate.commercialStatus !== "open"
  ) {
    return stale;
  }
  if (
    args.fork
      ? revision.status !== "finalized" || !revision.fingerprint
      : revision.status !== "draft"
  ) {
    return stale;
  }
  const labourLines = revision.lineItems.flatMap((item, index) =>
    isLabourLine(item) ? [index] : [],
  );
  if (args.line === undefined) {
    if (labourLines.length !== 0 || args.before !== undefined) return stale;
  } else {
    const existing = revision.lineItems[args.line];
    if (
      labourLines.length !== 1 ||
      labourLines[0] !== args.line ||
      !existing ||
      !args.before ||
      !sameLine(existing, args.before.hours, args.before.rateCents)
    ) {
      return stale;
    }
  }

  let base = current;
  let forked = false;
  try {
    if (args.fork) {
      base = await store.createRevisionFromFinalized({
        quoteId: args.quoteId,
        revision: revision.revision,
        expectedAggregateVersion: aggregate.aggregateVersion,
        expectedRevisionVersion: revision.revisionVersion,
        expectedFingerprint: revision.fingerprint as string,
      });
      forked = true;
    }
    const previous = base.revision.lineItems.map((item) => ({ ...item }));
    const next = previous.map((item) => ({ ...item }));
    const labour = {
      description:
        args.line === undefined ? "Labour" : (previous[args.line]?.description ?? "Labour"),
      quantity: args.hours,
      unitPrice: args.rateCents / 100,
    };
    if (args.line === undefined) next.push(labour);
    else next[args.line] = labour;
    const written = await updateDraft({
      quoteId: args.quoteId,
      revision: base.revision.revision,
      expectedAggregateVersion: base.aggregate.aggregateVersion,
      expectedRevisionVersion: base.revision.revisionVersion,
      patch: { lineItems: next },
    });
    const reverse = async (): Promise<boolean> => {
      const now = await store.getQuote(args.quoteId);
      if (
        !now ||
        now.revision.revisionId !== written.revision.revisionId ||
        now.revision.revisionVersion !== written.revision.revisionVersion
      ) {
        return false;
      }
      await updateDraft({
        quoteId: args.quoteId,
        revision: now.revision.revision,
        expectedAggregateVersion: now.aggregate.aggregateVersion,
        expectedRevisionVersion: now.revision.revisionVersion,
        patch: { lineItems: previous },
      });
      return true;
    };
    return { status: "saved", reverse };
  } catch {
    return {
      status: "refused",
      reason: forked
        ? `I couldn't save the labour on quote ${aggregate.number}. A new draft revision was started but has no changes.`
        : `I couldn't save the labour on quote ${aggregate.number}.`,
    };
  }
}
