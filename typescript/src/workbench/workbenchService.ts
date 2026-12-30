/**
 * NOLAN job workbench: working context across voice turns and restarts.
 *
 * - "What did we settle on for that deck?" resolves the job (one question if
 *   two fit) and reads what was approved from the quote register.
 * - "Allow eight hours at a hundred an hour" with no quote named is handed to
 *   the #973 voice quote path with the job's quote, which reads the figures
 *   back, saves them on "Nolan confirm" and offers "Nolan undo".
 * - Change notes, "hold off sending", the last saved quote change and when are
 *   kept here, so "where did we get to yesterday?" works after a restart.
 *
 * Quote figures are never stored here: they are read from the quote register.
 * Deterministic, no model call, and nothing is ever sent.
 */
import type { Project } from "../projects/project.js";
import type { QuoteSnapshot } from "../quotes/quoteLifecycle.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import {
  isLabourLine,
  isMixedLabourLine,
  labourCents,
  spokenDollars,
} from "../voice/voiceQuoteLabour.js";
import type { ApprovedScope, ApprovedScopeSource } from "./approvedScope.js";
import {
  NAMES_A_QUOTE,
  parseWorkbenchUtterance,
  quoteLabourSentence,
  type WorkbenchIntent,
} from "./workbenchGrammar.js";
import {
  NOTED_CHANGE_MAX_CHARS,
  NOTED_CHANGES_LIMIT,
  WorkbenchUnavailableError,
  type WorkbenchChoiceOption,
  type WorkbenchContext,
  type WorkbenchDocument,
  type WorkbenchStore,
} from "./workbenchStore.js";

/** A "which job?" question gets one answer within this window. */
export const WORKBENCH_CHOICE_TTL_MS = 10 * 60 * 1000;

export type WorkbenchReply = {
  reply: string;
  /** True when the workbench record changed. */
  changed: boolean;
};

/** The quote as the register holds it now. */
export type WorkbenchQuoteView = {
  quoteId: string;
  number: string;
  revision: number;
  status: "draft" | "reviewed" | "finalized";
  commercialStatus: string;
  labour: { description: string; hours: number; rateCents: number; amountCents: number } | null;
  lineCount: number;
  subtotalCents: number;
  totalCents: number;
  /** As recorded on the quote; absent means GST is not recorded. */
  taxRate: number | null;
};

export type WorkbenchView = {
  context: {
    activeProjectId: string | null;
    activeProjectTitle: string | null;
    activeQuoteNumber: string | null;
    notedChanges: string[];
    held: boolean;
    lastQuoteChange: { readBack: string; at: number; undone?: true } | null;
    lastActivityAt: number | null;
    lastReply: string | null;
    pendingChoice: string[] | null;
  };
  /** The job's quote from the register: null with no quote, "unavailable" when it can't be read. */
  quote: WorkbenchQuoteView | null | "unavailable";
  /** Something waits on the owner: a draft revision, notes not on the quote, or a hold. */
  needsDecision: boolean;
};

/** What the voice route hands the #973 quote path instead of the owner's words. */
export type WorkbenchPreparedUtterance = {
  transcript: string;
  alternatives: string[];
};

export type WorkbenchDeps = {
  store: WorkbenchStore;
  projects: { list(): Promise<Project[]> };
  approvedScope: ApprovedScopeSource;
  /** The quote register, read for the phone view and "where did we get to". */
  quotes?: QuoteRepository | null;
  clock?: () => number;
  timezone?: string;
};

const STOP_WORDS = new Set(["the", "that", "this", "a", "an", "for", "job", "our", "my", "one"]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(/'s$/, ""))
    .filter((word) => word.length > 0 && !STOP_WORDS.has(word));
}

function wordMatches(spoken: string, titleWords: readonly string[]): boolean {
  return titleWords.some(
    (word) => word === spoken || word === `${spoken}s` || `${word}s` === spoken,
  );
}

/** Projects whose title contains every spoken word. Done jobs only if nothing else fits. */
export function matchProjects(phrase: string, projects: readonly Project[]): Project[] {
  const spoken = words(phrase);
  if (spoken.length === 0) return [];
  const fits = projects.filter((project) => {
    const titleWords = words(project.title);
    return spoken.every((word) => wordMatches(word, titleWords));
  });
  const open = fits.filter((project) => project.status !== "done");
  return open.length > 0 ? open : fits;
}

function listChoice(options: readonly WorkbenchChoiceOption[]): string {
  const titles = options.slice(0, 4).map((option) => option.title);
  if (titles.length <= 1) return titles.join("");
  return `${titles.slice(0, -1).join(", ")} or ${titles.at(-1)}`;
}

const ORDINALS: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, last: -1 };

function resolveChoice(
  reply: string,
  options: readonly WorkbenchChoiceOption[],
): WorkbenchChoiceOption | undefined {
  const text = reply.toLowerCase();
  const ordinal = /\b(first|second|third|fourth|last)\b/.exec(text);
  if (ordinal && words(text).length <= 3) {
    const index = ORDINALS[ordinal[1]];
    return index === -1 ? options.at(-1) : options[index];
  }
  const spoken = words(text);
  if (spoken.length === 0) return undefined;
  const matches = options.filter((option) => {
    const titleWords = words(option.title);
    return (
      spoken.some((word) => wordMatches(word, titleWords)) &&
      // the word must tell this option apart from the others
      spoken.some(
        (word) =>
          wordMatches(word, titleWords) &&
          options.every((other) => other === option || !wordMatches(word, words(other.title))),
      )
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function dayKey(at: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

function spokenTime(at: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(at)
    .replace(/\s?([ap])\.?m\.?/i, (_m, p: string) => ` ${p.toLowerCase()}m`);
}

/** "earlier today", "yesterday" or "on Mon 14 Dec", in the owner's time zone. */
export function relativeDay(at: number, now: number, timezone: string): string {
  const then = dayKey(at, timezone);
  if (then === dayKey(now, timezone)) return "earlier today";
  // Step back from now one calendar day at a time; DST shifts are under 24 h.
  for (const hoursBack of [24, 25, 23]) {
    if (dayKey(now - hoursBack * 3_600_000, timezone) === then) return "yesterday";
  }
  return (
    "on " +
    new Intl.DateTimeFormat("en-AU", {
      timeZone: timezone,
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(at)
  );
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function quoteView(snapshot: QuoteSnapshot): WorkbenchQuoteView {
  const { aggregate, revision } = snapshot;
  const labourLines = revision.lineItems.filter(isLabourLine);
  const only = labourLines.length === 1 ? labourLines[0] : undefined;
  // "Labour and materials" is not hours at a rate, so it is not shown as such.
  const line = only && !isMixedLabourLine(only) ? only : undefined;
  const rateCents = line ? Math.round(line.unitPrice * 100) : 0;
  return {
    quoteId: aggregate.quoteId,
    number: aggregate.number,
    revision: revision.revision,
    status: revision.status,
    commercialStatus: aggregate.commercialStatus,
    labour: line
      ? {
          description: line.description,
          hours: line.quantity,
          rateCents,
          amountCents: labourCents(line.quantity, rateCents),
        }
      : null,
    lineCount: revision.lineItems.length,
    subtotalCents: Math.round(revision.subtotal * 100),
    totalCents: Math.round(revision.total * 100),
    taxRate: revision.taxRate ?? null,
  };
}

/** One spoken sentence about the quote as the register holds it. */
function describeQuote(quote: WorkbenchQuoteView): string {
  const state =
    quote.status === "finalized"
      ? `revision ${quote.revision}, finalized`
      : `draft revision ${quote.revision}, not finalized`;
  const labour = quote.labour
    ? ` Labour ${quote.labour.hours} hours at ${spokenDollars(quote.labour.rateCents)} an hour, ${spokenDollars(quote.labour.amountCents)} ex GST.`
    : "";
  return `Quote ${quote.number} is ${state}.${labour}`;
}

function describeLastChange(change: NonNullable<WorkbenchContext["lastQuoteChange"]>): string {
  return `${change.undone ? "Last change, since undone" : "Last saved"}: ${change.readBack}`;
}

function clipNote(text: string): string {
  return text.length <= NOTED_CHANGE_MAX_CHARS
    ? text
    : `${text.slice(0, NOTED_CHANGE_MAX_CHARS - 3)}...`;
}

function withNotes(
  context: WorkbenchContext,
  notes: readonly string[],
  now: number,
): WorkbenchContext {
  if (notes.length === 0) return context;
  const existing = context.notedChanges ?? [];
  const added = notes
    .map(clipNote)
    .filter((text) => !existing.some((note) => note.text.toLowerCase() === text.toLowerCase()))
    .map((text) => ({ text, at: now }));
  return { ...context, notedChanges: [...existing, ...added].slice(-NOTED_CHANGES_LIMIT) };
}

export class WorkbenchService {
  readonly #deps: WorkbenchDeps;
  readonly #clock: () => number;
  readonly #timezone: string;

  constructor(deps: WorkbenchDeps) {
    this.#deps = deps;
    this.#clock = deps.clock ?? Date.now;
    this.#timezone = deps.timezone ?? "Australia/Melbourne";
  }

  /**
   * Before the voice session sees a wake-authorised final utterance: a labour
   * clause with no quote named is rewritten to name the job's quote, so the
   * #973 path reads it back and saves it. Change notes said with it are kept.
   * `null` leaves the utterance as spoken.
   */
  async prepareUtterance(
    transcript: string,
    alternatives: readonly string[] = [],
  ): Promise<WorkbenchPreparedUtterance | null> {
    const intent = parseWorkbenchUtterance(transcript);
    if (intent.kind !== "work" || intent.labour === undefined) return null;
    let doc: WorkbenchDocument;
    try {
      doc = await this.#deps.store.read();
    } catch {
      return null;
    }
    const quote = doc.context.activeQuote;
    if (!quote) return null;
    const rewrite = (text: string): string => {
      const parsed = parseWorkbenchUtterance(text);
      if (parsed.kind !== "work" || parsed.labour === undefined) return text;
      return quoteLabourSentence(quote.number, parsed.labour, parsed.materialsOpen);
    };
    const now = this.#clock();
    if (intent.notes.length > 0 || intent.hold) {
      try {
        await this.#deps.store.update((current) => ({
          ...current,
          context: {
            ...withNotes(current.context, intent.notes, now),
            ...(intent.hold ? { held: true } : {}),
            lastActivityAt: now,
          },
        }));
      } catch {
        // Notes are context only; the quote change still goes to read-back.
      }
    }
    return {
      transcript: rewrite(transcript),
      alternatives: alternatives.map(rewrite),
    };
  }

  /**
   * After a confirmed quote change was saved: remember it for "where did we get
   * to", only when it is this job's quote. Another quote's change is not ours.
   */
  async recordQuoteChange(quoteId: string, readBack: string): Promise<void> {
    const now = this.#clock();
    await this.#deps.store.update((doc) =>
      doc.context.activeQuote?.quoteId === quoteId
        ? {
            ...doc,
            context: {
              ...doc.context,
              lastQuoteChange: { readBack, at: now },
              lastActivityAt: now,
              lastReply: `Saved. ${readBack}`,
            },
          }
        : doc,
    );
  }

  /** After "Nolan undo" reversed that same change: stop calling it saved. */
  async recordQuoteUndo(quoteId: string, readBack: string): Promise<void> {
    const now = this.#clock();
    await this.#deps.store.update((doc) => {
      const { activeQuote, lastQuoteChange } = doc.context;
      if (activeQuote?.quoteId !== quoteId || lastQuoteChange?.readBack !== readBack) return doc;
      return {
        ...doc,
        context: {
          ...doc.context,
          lastQuoteChange: { ...lastQuoteChange, undone: true },
          lastActivityAt: now,
          lastReply: `Undone. The labour on quote ${activeQuote.number} is back how it was.`,
        },
      };
    });
  }

  /**
   * Handle one wake-authorised final utterance the rest of NOLAN didn't
   * recognise. `null` means "not a workbench request".
   */
  async handle(transcript: string): Promise<WorkbenchReply | null> {
    let doc: WorkbenchDocument;
    try {
      doc = await this.#deps.store.read();
    } catch (error: unknown) {
      if (!(error instanceof WorkbenchUnavailableError)) throw error;
      if (parseWorkbenchUtterance(transcript).kind === "none") return null;
      return {
        reply: "My job workbench record can't be read right now, so I've changed nothing.",
        changed: false,
      };
    }
    const now = this.#clock();
    const pending = doc.context.pendingChoice;
    try {
      if (pending && now - pending.askedAt <= WORKBENCH_CHOICE_TTL_MS) {
        const chosen = resolveChoice(transcript, pending.options);
        if (chosen) return await this.#recall(chosen.projectId, now);
      }
      const answered = await this.#dispatch(parseWorkbenchUtterance(transcript), doc, now);
      if (answered === null && pending) {
        // An unrelated utterance ends the open question.
        await this.#deps.store.update((current) => {
          const { pendingChoice: _dropped, ...context } = current.context;
          return { ...current, context };
        });
      }
      return answered;
    } catch {
      return {
        reply:
          "I couldn't save that to the job workbench, so nothing changed. Try again in a moment.",
        changed: false,
      };
    }
  }

  async #dispatch(
    intent: WorkbenchIntent,
    doc: WorkbenchDocument,
    now: number,
  ): Promise<WorkbenchReply | null> {
    const context = doc.context;
    const job = context.activeProjectTitle;
    switch (intent.kind) {
      case "none":
        return null;
      case "resume":
        return this.#resume(doc, now);
      case "recall":
        return this.#recallPhrase(intent.jobPhrase, intent.explicit, now);
      case "not-understood":
        return this.#say(`I didn't follow "${intent.clause}". Nothing changed.`, now);
      case "show-phone":
        if (!job) return this.#say("We're not on a job yet. Tell me which job.", now);
        return this.#say(
          `It's on your phone: open the HUD, Job draft. ${job}${context.activeQuote ? `, quote ${context.activeQuote.number}` : ""}. Nothing has been sent.`,
          now,
        );
      case "what-changed":
        if (!context.lastQuoteChange) {
          return this.#say(
            job ? `No quote change has been saved for ${job} yet.` : "We're not on a job yet.",
            now,
          );
        }
        return this.#say(describeLastChange(context.lastQuoteChange), now);
      case "read-quote": {
        if (!job) return this.#say("We're not on a job yet. Tell me which job.", now);
        const quote = await this.#readQuote(context);
        if (quote === null) return this.#say(`There's no quote for ${job} yet.`, now);
        if (quote === "unavailable") {
          return this.#say("I can't read the quote register right now.", now);
        }
        return this.#say(describeQuote(quote), now);
      }
      case "work": {
        if (!job) {
          // Free-text notes with no job in context are not ours to claim.
          if (intent.labour === undefined && !intent.hold) return null;
          return {
            reply:
              "Which job is that for? Say what did we settle on for the job first, or name the quote. Nothing changed.",
            changed: false,
          };
        }
        if (intent.labour !== undefined) {
          // Reaching here means the job has no quote to hand the change to.
          return this.#say(
            `There's no quote for ${job} yet, so I can't put labour on it. Make one with New quote first. Nothing changed.`,
            now,
          );
        }
        const parts: string[] = [];
        if (intent.notes.length > 0) {
          parts.push(`Noted for ${job}: ${intent.notes.join("; ")}. It's not on the quote yet.`);
        }
        if (intent.hold) {
          parts.push(
            `Holding ${job}${context.activeQuote ? `'s quote ${context.activeQuote.number}` : ""}. Nothing has been sent, and nothing goes out without your approval.`,
          );
        }
        if (intent.materialsOpen && parts.length === 0) {
          parts.push("Materials stay open. Nothing changed.");
        }
        const reply = parts.join(" ");
        await this.#deps.store.update((current) => ({
          ...current,
          context: {
            ...withNotes(current.context, intent.notes, now),
            ...(intent.hold ? { held: true } : {}),
            lastActivityAt: now,
            lastReply: reply,
          },
        }));
        return { reply, changed: true };
      }
    }
  }

  async #say(reply: string, now: number): Promise<WorkbenchReply> {
    await this.#deps.store.update((doc) => ({
      ...doc,
      context: { ...doc.context, lastActivityAt: now, lastReply: reply },
    }));
    return { reply, changed: true };
  }

  async #readQuote(context: WorkbenchContext): Promise<WorkbenchQuoteView | null | "unavailable"> {
    if (!context.activeQuote) return null;
    if (!this.#deps.quotes) return "unavailable";
    try {
      const snapshot = await this.#deps.quotes.getQuote(context.activeQuote.quoteId);
      return snapshot ? quoteView(snapshot) : null;
    } catch {
      return "unavailable";
    }
  }

  async #resume(doc: WorkbenchDocument, now: number): Promise<WorkbenchReply> {
    const context = doc.context;
    if (context.lastActivityAt === undefined || !context.activeProjectId) {
      return { reply: "We haven't worked on a job together yet.", changed: false };
    }
    const when = relativeDay(context.lastActivityAt, now, this.#timezone);
    const parts = [
      `${capitalise(when)}, about ${spokenTime(context.lastActivityAt, this.#timezone)}, we were on ${context.activeProjectTitle ?? "a job"}${context.activeQuote ? `, quote ${context.activeQuote.number}` : ""}.`,
    ];
    if (context.lastQuoteChange) parts.push(describeLastChange(context.lastQuoteChange));
    const quote = await this.#readQuote(context);
    if (quote && quote !== "unavailable" && quote.status !== "finalized") {
      parts.push(`Draft revision ${quote.revision} isn't finalized yet.`);
    }
    if (quote === "unavailable" && context.activeQuote) {
      parts.push(
        "I can't read the quote register right now, so I can't say where the quote stands.",
      );
    }
    const notes = context.notedChanges ?? [];
    if (notes.length > 0) {
      parts.push(`Noted, not on the quote yet: ${notes.map((note) => note.text).join("; ")}.`);
    }
    parts.push(context.held ? "It's on hold and nothing has been sent." : "Nothing has been sent.");
    return this.#say(parts.join(" "), now);
  }

  async #recallPhrase(
    phrase: string,
    explicit: boolean,
    now: number,
  ): Promise<WorkbenchReply | null> {
    let projects: Project[];
    try {
      projects = await this.#deps.projects.list();
    } catch {
      return explicit
        ? { reply: "I can't read your jobs right now, so I can't look that up.", changed: false }
        : null;
    }
    const doc = await this.#deps.store.read();
    // Context first: "that deck" means the job we're on, if it fits.
    const active = doc.context.activeProjectId
      ? projects.find((project) => project.id === doc.context.activeProjectId)
      : undefined;
    if (active && matchProjects(phrase, [active]).length === 1) {
      return this.#recall(active.id, now, projects);
    }
    const matches = matchProjects(phrase, projects);
    if (matches.length === 0) {
      return explicit ? this.#say(`I can't find a job matching "${phrase}".`, now) : null;
    }
    if (matches.length === 1) return this.#recall(matches[0].id, now, projects);
    const options = matches.slice(0, 4).map((project) => ({
      projectId: project.id,
      title: project.title,
    }));
    const reply = `${matches.length} jobs fit: ${listChoice(options)}. Which one?`;
    await this.#deps.store.update((current) => ({
      ...current,
      context: {
        ...current.context,
        pendingChoice: { options, askedAt: now, jobPhrase: phrase, explicit },
        lastActivityAt: now,
        lastReply: reply,
      },
    }));
    return { reply, changed: true };
  }

  async #recall(projectId: string, now: number, known?: Project[]): Promise<WorkbenchReply> {
    let projects = known;
    if (!projects) {
      try {
        projects = await this.#deps.projects.list();
      } catch {
        return { reply: "I can't read your jobs right now.", changed: false };
      }
    }
    const project = projects.find((candidate) => candidate.id === projectId);
    if (!project) return { reply: "That job is no longer on record.", changed: false };
    const scope = await this.#deps.approvedScope.forProject(project.id);
    const reply = recallReply(project, scope);
    const quote =
      scope.status === "found"
        ? { quoteId: scope.quote.quoteId, number: scope.quote.number }
        : scope.status === "unfinalized"
          ? { quoteId: scope.quoteId, number: scope.number }
          : undefined;
    await this.#deps.store.update((current) => {
      const { pendingChoice: _dropped, ...rest } = current.context;
      const sameJob = rest.activeProjectId === project.id;
      // A different job starts fresh: its notes, hold and last change are its own.
      const base: WorkbenchContext = sameJob
        ? rest
        : {
            ...(rest.lastActivityAt === undefined ? {} : { lastActivityAt: rest.lastActivityAt }),
          };
      const { activeQuote: _oldQuote, ...withoutQuote } = base;
      return {
        ...current,
        context: {
          ...withoutQuote,
          activeProjectId: project.id,
          activeProjectTitle: project.title,
          ...(quote ? { activeQuote: quote } : {}),
          lastActivityAt: now,
          lastReply: reply,
        },
      };
    });
    return { reply, changed: true };
  }

  /** The phone view: context from the record, figures from the quote register. */
  async view(): Promise<WorkbenchView> {
    const doc = await this.#deps.store.read();
    const context = doc.context;
    const quote = await this.#readQuote(context);
    const notes = (context.notedChanges ?? []).map((note) => note.text);
    const needsDecision =
      Boolean(context.activeProjectId) &&
      (notes.length > 0 ||
        context.held === true ||
        (quote !== null && quote !== "unavailable" && quote.status !== "finalized"));
    return {
      context: {
        activeProjectId: context.activeProjectId ?? null,
        activeProjectTitle: context.activeProjectTitle ?? null,
        activeQuoteNumber: context.activeQuote?.number ?? null,
        notedChanges: notes,
        held: context.held ?? false,
        lastQuoteChange: context.lastQuoteChange ?? null,
        lastActivityAt: context.lastActivityAt ?? null,
        lastReply: context.lastReply ?? null,
        pendingChoice: context.pendingChoice
          ? context.pendingChoice.options.map((option) => option.title)
          : null,
      },
      quote,
      needsDecision,
    };
  }
}

/** Whether an utterance already names its quote ("on quote 1042 …"). */
export function namesAQuote(transcript: string): boolean {
  return NAMES_A_QUOTE.test(transcript.trim().toLowerCase());
}

function recallReply(project: Project, scope: ApprovedScope): string {
  const parts: string[] = [`${project.title}.`];
  switch (scope.status) {
    case "found": {
      const quote = scope.quote;
      const lines = quote.lineDescriptions.slice(0, 4).join("; ");
      parts.push(
        `Last approved: quote ${quote.number} revision ${quote.revision}, ${spokenDollars(quote.subtotalCents)} ex GST` +
          (quote.totalCents !== quote.subtotalCents
            ? `, ${spokenDollars(quote.totalCents)} with GST`
            : "") +
          `${lines ? `: ${lines}` : ""}.`,
      );
      if (quote.commercialStatus !== "open") parts.push(`The client ${quote.commercialStatus} it.`);
      break;
    }
    case "unfinalized":
      parts.push(
        `Quote ${scope.number} revision ${scope.revision} is still a draft at ${spokenDollars(scope.totalCents)}. That's a suggestion, not an approved scope.`,
      );
      break;
    case "none":
      parts.push("There's no quote on record for it.");
      break;
    case "unavailable":
      parts.push("I can't read the quote register right now, so I can't say what was approved.");
      break;
  }
  if (project.notes?.trim()) {
    const notes = project.notes.trim().replace(/\s+/g, " ");
    parts.push(
      `Job notes, not a commitment: ${notes.length > 200 ? `${notes.slice(0, 197)}...` : notes}`,
    );
  }
  return parts.join(" ");
}
