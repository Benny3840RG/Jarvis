/**
 * NOLAN job workbench: answers "what did we settle on for that deck?", builds
 * and corrects a working draft by voice, and resumes "where did we get to?"
 * from the durable workbench record.
 *
 * Deterministic. It reads projects and the quote register, and writes only its
 * own record (`jarvis-workbench.json`). It never edits, finalizes or sends a
 * quote, and never contacts anyone.
 */
import { randomUUID } from "node:crypto";
import type { Project } from "../projects/project.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import { planPromotion, promoteDraft } from "./promoteDraft.js";
import type { ApprovedScope, ApprovedScopeSource } from "./approvedScope.js";
import {
  applyDraftEdits,
  DraftEditError,
  describeDraft,
  describeLastChange,
  formatMoney,
  knownSubtotalCents,
  labourCents,
  newJobDraft,
  outstandingDecisions,
  type DraftBaseQuote,
  type JobDraft,
} from "./jobDraft.js";
import { parseWorkbenchUtterance, type WorkbenchIntent } from "./workbenchGrammar.js";
import {
  WorkbenchUnavailableError,
  type WorkbenchChoiceOption,
  type WorkbenchDocument,
  type WorkbenchStore,
} from "./workbenchStore.js";

/** A "which job?" question gets one answer within this window. */
export const WORKBENCH_CHOICE_TTL_MS = 10 * 60 * 1000;

export type WorkbenchReply = {
  reply: string;
  /** True when the workbench record changed (draft or context). */
  changed: boolean;
};

export type WorkbenchView = {
  context: {
    activeProjectId: string | null;
    activeProjectTitle: string | null;
    lastActivityAt: number | null;
    lastReply: string | null;
    pendingChoice: string[] | null;
  };
  draft: WorkbenchDraftView | null;
};

export type WorkbenchDraftView = {
  id: string;
  projectId: string;
  projectTitle: string;
  version: number;
  status: "working-draft";
  held: boolean;
  sendable: false;
  base: DraftBaseQuote | null;
  scopeChanges: string[];
  labour: { hours: number; rateCents: number; amountCents: number; rateSource: string } | null;
  materials: { status: "pending" } | { status: "set"; amountCents: number };
  gst: string;
  knownSubtotalCents: number | null;
  outstanding: string[];
  summary: string;
  history: { version: number; at: number; change: string }[];
  /** Turning this draft into a draft quote revision (needs the owner's tap). */
  promotion: WorkbenchPromotionView;
  updatedAt: number;
};

export type WorkbenchPromotionView =
  | { status: "ready"; draftVersion: number; summary: string; reopensAccepted: boolean }
  | { status: "blocked"; reason: string }
  | { status: "done"; quoteNumber: string; revision: number; draftVersion: number };

export type WorkbenchPromoteResult =
  | { status: "created"; quoteNumber: string; revision: number; reply: string }
  | { status: "refused"; reply: string };

export type WorkbenchDeps = {
  store: WorkbenchStore;
  projects: { list(): Promise<Project[]> };
  approvedScope: ApprovedScopeSource;
  /** The owner's default labour rate in cents; 0 or undefined means unset. */
  defaultLabourRateCents?: () => Promise<number | undefined>;
  clock?: () => number;
  timezone?: string;
  newId?: () => string;
  /** The quote register, for turning a draft into a draft quote revision. Null leaves it off. */
  quotes?: QuoteRepository | null;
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

function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export class WorkbenchService {
  readonly #deps: WorkbenchDeps;
  readonly #clock: () => number;
  readonly #timezone: string;
  readonly #newId: () => string;

  constructor(deps: WorkbenchDeps) {
    this.#deps = deps;
    this.#clock = deps.clock ?? Date.now;
    this.#timezone = deps.timezone ?? "Australia/Melbourne";
    this.#newId = deps.newId ?? randomUUID;
  }

  /**
   * Handle one wake-authorised final utterance. `null` means "not a workbench
   * request": the caller carries on with its other responders.
   */
  async handle(
    transcript: string,
    alternatives: readonly string[] = [],
  ): Promise<WorkbenchReply | null> {
    let doc: WorkbenchDocument;
    try {
      doc = await this.#deps.store.read();
    } catch (error: unknown) {
      if (!(error instanceof WorkbenchUnavailableError)) throw error;
      const intent = parseWorkbenchUtterance(transcript);
      if (intent.kind === "none") return null;
      return {
        reply: "My job workbench record can't be read right now, so I've changed nothing.",
        changed: false,
      };
    }
    const now = this.#clock();

    const pending = doc.context.pendingChoice;
    if (pending && now - pending.askedAt <= WORKBENCH_CHOICE_TTL_MS) {
      const chosen = resolveChoice(transcript, pending.options);
      if (chosen) return this.#recall(chosen.projectId, now);
    }

    const intent = parseWorkbenchUtterance(transcript);
    // A figure the recogniser heard two ways ("six" / "sixty") is confirmed,
    // never picked (handover: "If recognition is uncertain, confirm the figure").
    if (intent.kind === "edit" || intent.kind === "not-understood") {
      const heard = figuresKey(intent);
      const other = alternatives.find((alternative) => {
        const parsed = parseWorkbenchUtterance(alternative);
        return parsed.kind !== "none" && figuresKey(parsed) !== heard;
      });
      if (other !== undefined) {
        return this.#say(
          `I heard that two ways: "${clip(transcript)}" or "${clip(other)}". Say the figure again. Nothing changed.`,
          now,
        );
      }
    }
    let answered: WorkbenchReply | null;
    try {
      answered = await this.#dispatch(intent, doc, now);
    } catch {
      // A failed read of jobs or a failed save: the record is written
      // atomically, so nothing was half-saved. Say so rather than guess.
      return {
        reply:
          "I couldn't save that to the job workbench, so nothing changed. Try again in a moment.",
        changed: false,
      };
    }
    if (answered === null && pending) {
      // An unrelated utterance ends the open question.
      await this.#deps.store.update((current) => {
        const { pendingChoice: _dropped, ...context } = current.context;
        return { ...current, context };
      });
    }
    return answered;
  }

  async #dispatch(
    intent: WorkbenchIntent,
    doc: WorkbenchDocument,
    now: number,
  ): Promise<WorkbenchReply | null> {
    switch (intent.kind) {
      case "none":
        return null;
      case "resume":
        return this.#resume(doc, now);
      case "recall":
        return this.#recallPhrase(intent.jobPhrase, intent.explicit, now);
      case "read-draft":
      case "show-phone":
      case "what-changed": {
        const draft = activeDraft(doc);
        if (!draft) {
          return this.#say(
            doc.context.activeProjectTitle
              ? `There's no working draft for ${doc.context.activeProjectTitle} yet.`
              : "We're not on a job yet. Tell me which job.",
            now,
          );
        }
        if (intent.kind === "show-phone") {
          return this.#say(
            `It's on your phone: open the HUD, Job draft. ${draft.projectTitle}, version ${draft.version}. Nothing has been sent.`,
            now,
          );
        }
        return this.#say(
          intent.kind === "read-draft" ? describeDraft(draft) : describeLastChange(draft),
          now,
        );
      }
      case "promote-request": {
        const draft = activeDraft(doc);
        if (!draft || draft.version === 0) {
          return this.#say("There's no working draft to turn into a quote revision yet.", now);
        }
        const plan = await this.#promotionView(draft);
        const reply =
          plan.status === "done"
            ? `Already done: quote ${plan.quoteNumber} revision ${plan.revision}. Nothing was sent.`
            : plan.status === "blocked"
              ? `${plan.reason} Nothing changed.`
              : `${plan.summary} To go ahead, tap Make quote revision on the Job draft card. I won't do it on voice alone.`;
        return this.#say(reply, now);
      }
      case "not-understood":
        return this.#say(`I didn't follow "${intent.clause}". Nothing changed.`, now);
      case "edit":
        return this.#edit(intent, doc, now);
    }
  }

  async #say(reply: string, now: number): Promise<WorkbenchReply> {
    await this.#deps.store.update((doc) => ({
      ...doc,
      context: { ...doc.context, lastActivityAt: now, lastReply: reply },
    }));
    return { reply, changed: true };
  }

  async #resume(doc: WorkbenchDocument, now: number): Promise<WorkbenchReply> {
    const context = doc.context;
    if (context.lastActivityAt === undefined || !context.activeProjectId) {
      return { reply: "We haven't worked on a job together yet.", changed: false };
    }
    const when = relativeDay(context.lastActivityAt, now, this.#timezone);
    const parts = [
      `${capitalise(when)}, about ${spokenTime(context.lastActivityAt, this.#timezone)}, we were on ${context.activeProjectTitle ?? "a job"}.`,
    ];
    const draft = activeDraft(doc);
    if (draft && draft.version > 0) {
      const labour = labourCents(draft.state.labour);
      const bits: string[] = [];
      if (draft.state.scopeChanges.length > 0) {
        bits.push(draft.state.scopeChanges.map((change) => change.text).join("; "));
      }
      if (labour !== undefined && draft.state.labour) {
        bits.push(`Labour ${draft.state.labour.hours} hours, ${formatMoney(labour)}`);
      }
      parts.push(
        `Working draft version ${draft.version}${bits.length > 0 ? `: ${bits.join(". ")}` : ""}.`,
      );
      const open = outstandingDecisions(draft);
      parts.push(`Still to decide: ${joinList(open)}.`);
      parts.push(
        draft.state.held ? "It's on hold and nothing has been sent." : "Nothing has been sent.",
      );
    } else {
      parts.push("No draft changes were made.");
    }
    const reply = parts.join(" ");
    return this.#say(reply, now);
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
    const doc = await this.#deps.store.read();
    const draft = doc.drafts.find((candidate) => candidate.projectId === project.id);
    const reply = recallReply(project, scope, draft);
    await this.#deps.store.update((current) => {
      const { pendingChoice: _dropped, ...context } = current.context;
      return {
        ...current,
        context: {
          ...context,
          activeProjectId: project.id,
          activeProjectTitle: project.title,
          lastActivityAt: now,
          lastReply: reply,
        },
      };
    });
    return { reply, changed: true };
  }

  async #edit(
    intent: Extract<WorkbenchIntent, { kind: "edit" }>,
    doc: WorkbenchDocument,
    now: number,
  ): Promise<WorkbenchReply | null> {
    const projectId = doc.context.activeProjectId;
    if (!projectId) {
      // A free-text change with no job in context is not ours to claim.
      if (intent.scopeOnly) return null;
      return { reply: "Which job is that for? Nothing changed.", changed: false };
    }
    const title = doc.context.activeProjectTitle ?? "this job";
    let draft = doc.drafts.find((candidate) => candidate.projectId === projectId);
    if (!draft) {
      const scope = await this.#deps.approvedScope.forProject(projectId);
      draft = newJobDraft({
        id: this.#newId(),
        projectId,
        projectTitle: title,
        base: scope.status === "found" ? baseFromScope(scope) : null,
        now,
      });
    }
    let rate: number | undefined;
    try {
      const value = await this.#deps.defaultLabourRateCents?.();
      rate = value !== undefined && value > 0 ? value : undefined;
    } catch {
      rate = undefined;
    }
    let next: JobDraft;
    try {
      next = applyDraftEdits(draft, intent.edits, now, rate);
    } catch (error: unknown) {
      if (error instanceof DraftEditError) {
        return this.#say(`${error.message} Nothing changed.`, now);
      }
      throw error;
    }
    const onlyCorrection = intent.edits.every((edit) => edit.kind === "correct-last");
    const onlyHold = intent.edits.every((edit) => edit.kind === "hold");
    let reply: string;
    if (onlyHold) {
      reply = `Holding the ${title} draft. Nothing has been sent, and nothing goes out without your approval.`;
    } else if (intent.reportChange || onlyCorrection) {
      reply = describeLastChange(next);
    } else {
      reply = describeDraft(next);
    }
    const saved = next;
    await this.#deps.store.update((current) => ({
      ...current,
      drafts: [...current.drafts.filter((candidate) => candidate.projectId !== projectId), saved],
      context: { ...current.context, lastActivityAt: now, lastReply: reply },
    }));
    return { reply, changed: true };
  }

  /** The phone view: same draft, same wording, read from the durable record. */
  async view(): Promise<WorkbenchView> {
    const doc = await this.#deps.store.read();
    const draft = activeDraft(doc);
    const context = doc.context;
    return {
      context: {
        activeProjectId: context.activeProjectId ?? null,
        activeProjectTitle: context.activeProjectTitle ?? null,
        lastActivityAt: context.lastActivityAt ?? null,
        lastReply: context.lastReply ?? null,
        pendingChoice: context.pendingChoice
          ? context.pendingChoice.options.map((option) => option.title)
          : null,
      },
      draft: draft ? draftView(draft, await this.#promotionView(draft)) : null,
    };
  }

  async #promotionView(draft: JobDraft): Promise<WorkbenchPromotionView> {
    if (draft.promotion && draft.promotion.draftVersion === draft.version) {
      return {
        status: "done",
        quoteNumber: draft.promotion.quoteNumber,
        revision: draft.promotion.revision,
        draftVersion: draft.promotion.draftVersion,
      };
    }
    const quotes = this.#deps.quotes;
    if (!quotes) {
      return {
        status: "blocked",
        reason:
          "The quote register isn't connected here, so a draft can't become a quote revision.",
      };
    }
    if (!draft.base) return toView(planPromotion(draft, null), draft);
    try {
      return toView(planPromotion(draft, await quotes.getQuote(draft.base.quoteId)), draft);
    } catch {
      return { status: "blocked", reason: "The quote register can't be read right now." };
    }
  }

  /**
   * The owner's tap on "Make quote revision": bound to this exact draft id and
   * version. Any change to the draft since the owner looked is refused.
   */
  async promote(draftId: string, draftVersion: number): Promise<WorkbenchPromoteResult> {
    const quotes = this.#deps.quotes;
    if (!quotes) {
      return {
        status: "refused",
        reply: "The quote register isn't connected here. Nothing changed.",
      };
    }
    const doc = await this.#deps.store.read();
    const draft = doc.drafts.find((candidate) => candidate.id === draftId);
    if (!draft) return { status: "refused", reply: "That draft isn't on record. Nothing changed." };
    if (draft.version !== draftVersion) {
      return {
        status: "refused",
        reply: `The draft changed since you looked (it's now version ${draft.version}). Check it and tap again. Nothing changed.`,
      };
    }
    if (draft.promotion && draft.promotion.draftVersion === draftVersion) {
      return {
        status: "created",
        quoteNumber: draft.promotion.quoteNumber,
        revision: draft.promotion.revision,
        reply: `Already done: quote ${draft.promotion.quoteNumber} revision ${draft.promotion.revision} is the draft revision. Nothing was sent.`,
      };
    }
    let outcome;
    try {
      outcome = await promoteDraft(draft, quotes);
    } catch {
      return {
        status: "refused",
        reply:
          "That didn't finish. Nothing was sent. Tap again: Jarvis reads the quote back and picks up where it stopped.",
      };
    }
    if (outcome.status === "refused")
      return { status: "refused", reply: `${outcome.reason} Nothing changed.` };
    const now = this.#clock();
    const reply = `Done: quote ${outcome.quoteNumber} revision ${outcome.revision} is a draft revision from the ${draft.projectTitle} draft. Review and finalize it on the quote page. Nothing was sent.`;
    const promotion = {
      quoteId: outcome.quoteId,
      quoteNumber: outcome.quoteNumber,
      revision: outcome.revision,
      draftVersion,
      at: now,
    };
    await this.#deps.store.update((current) => ({
      ...current,
      drafts: current.drafts.map((candidate) =>
        candidate.id === draftId ? { ...candidate, promotion } : candidate,
      ),
      context: { ...current.context, lastActivityAt: now, lastReply: reply },
    }));
    return {
      status: "created",
      quoteNumber: outcome.quoteNumber,
      revision: outcome.revision,
      reply,
    };
  }
}

function toView(plan: ReturnType<typeof planPromotion>, draft: JobDraft): WorkbenchPromotionView {
  return plan.status === "ready"
    ? {
        status: "ready",
        draftVersion: draft.version,
        summary: plan.summary,
        reopensAccepted: plan.reopensAccepted,
      }
    : plan;
}

/** The figures an utterance would set, ignoring free-text wording. */
function figuresKey(intent: WorkbenchIntent): string {
  if (intent.kind !== "edit") return `kind:${intent.kind}`;
  return JSON.stringify(intent.edits.filter((edit) => edit.kind !== "scope"));
}

function clip(text: string): string {
  const flat = text.trim().replace(/\s+/g, " ");
  return flat.length > 80 ? `${flat.slice(0, 77)}...` : flat;
}

function activeDraft(doc: WorkbenchDocument): JobDraft | undefined {
  const projectId = doc.context.activeProjectId;
  return projectId ? doc.drafts.find((draft) => draft.projectId === projectId) : undefined;
}

function baseFromScope(scope: Extract<ApprovedScope, { status: "found" }>): DraftBaseQuote {
  return {
    quoteId: scope.quote.quoteId,
    number: scope.quote.number,
    revision: scope.quote.revision,
    subtotalCents: scope.quote.subtotalCents,
    totalCents: scope.quote.totalCents,
    ...(scope.quote.taxRate === undefined ? {} : { taxRate: scope.quote.taxRate }),
  };
}

function recallReply(project: Project, scope: ApprovedScope, draft: JobDraft | undefined): string {
  const parts: string[] = [`${project.title}.`];
  switch (scope.status) {
    case "found": {
      const quote = scope.quote;
      const lines = quote.lineDescriptions.slice(0, 4).join("; ");
      parts.push(
        `Last approved: quote ${quote.number} revision ${quote.revision}, ${formatMoney(quote.subtotalCents)} ex GST` +
          (quote.totalCents !== quote.subtotalCents
            ? `, ${formatMoney(quote.totalCents)} with GST`
            : "") +
          `${lines ? `: ${lines}` : ""}.`,
      );
      if (quote.commercialStatus !== "open") parts.push(`The client ${quote.commercialStatus} it.`);
      break;
    }
    case "unfinalized":
      parts.push(
        `Quote ${scope.number} revision ${scope.revision} is still a draft at ${formatMoney(scope.totalCents)}. That's a suggestion, not an approved scope.`,
      );
      break;
    case "none":
      parts.push("There's no approved quote on record for it.");
      break;
    case "unavailable":
      parts.push("I can't read the quote register right now, so I can't say what was approved.");
      break;
  }
  if (draft && draft.version > 0) {
    parts.push(
      `Since then, a working draft, version ${draft.version}, not approved` +
        (draft.state.scopeChanges.length > 0
          ? `: ${draft.state.scopeChanges.map((change) => change.text).join("; ")}.`
          : "."),
    );
    const known = knownSubtotalCents(draft.state);
    if (scope.status === "found" && known !== undefined && known !== scope.quote.subtotalCents) {
      parts.push(
        `Prices differ: approved ${formatMoney(scope.quote.subtotalCents)} ex GST, draft ${formatMoney(known)}.`,
      );
    }
  }
  if (project.notes?.trim()) {
    const notes = project.notes.trim().replace(/\s+/g, " ");
    parts.push(
      `Job notes, not a commitment: ${notes.length > 200 ? `${notes.slice(0, 197)}...` : notes}`,
    );
  }
  return parts.join(" ");
}

export function draftView(
  draft: JobDraft,
  promotion: WorkbenchPromotionView = {
    status: "blocked",
    reason: "The quote register isn't connected here, so a draft can't become a quote revision.",
  },
): WorkbenchDraftView {
  const labour = labourCents(draft.state.labour);
  return {
    id: draft.id,
    projectId: draft.projectId,
    projectTitle: draft.projectTitle,
    version: draft.version,
    status: "working-draft",
    held: draft.state.held,
    sendable: false,
    base: draft.base,
    scopeChanges: draft.state.scopeChanges.map((change) => change.text),
    labour:
      draft.state.labour && labour !== undefined
        ? {
            hours: draft.state.labour.hours,
            rateCents: draft.state.labour.rateCents,
            amountCents: labour,
            rateSource: draft.state.labour.rateSource,
          }
        : null,
    materials: draft.state.materials,
    gst: draft.state.gst,
    knownSubtotalCents: knownSubtotalCents(draft.state) ?? null,
    outstanding: outstandingDecisions(draft),
    summary: describeDraft(draft),
    history: draft.history.map((entry) => ({
      version: entry.version,
      at: entry.at,
      change: entry.change,
    })),
    promotion,
    updatedAt: draft.updatedAt,
  };
}
