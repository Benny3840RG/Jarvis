/**
 * Durable record of NOLAN's working context: which job and quote we're on,
 * changes noted that aren't on the quote yet, "hold off sending", the last
 * quote change saved, and when. It is what lets "Nolan, where did we get to
 * yesterday?" work after a restart.
 *
 * It holds **no quote figures**. Labour, materials and totals live only in the
 * quote register (edited through the #973 voice quote path), so there is one
 * source of truth for the current draft.
 *
 * One JSON document, written atomically under the shared file lock. A document
 * that cannot be read is never replaced or set aside: the workbench reports
 * itself unavailable and the file is left for the owner.
 */
import { promises as fs } from "node:fs";
import { writePrivateJsonFile } from "../persistence/atomicJsonFile.js";
import { jarvisDataFile } from "../persistence/jarvisDataPaths.js";
import { JsonFileLock } from "../persistence/jsonFileLock.js";

export const WORKBENCH_DOCUMENT_VERSION = 2 as const;

/** Noted changes kept for the active job. Older ones drop off first. */
export const NOTED_CHANGES_LIMIT = 20;
export const NOTED_CHANGE_MAX_CHARS = 200;

export type WorkbenchChoiceOption = { projectId: string; title: string };

export type WorkbenchQuoteRef = { quoteId: string; number: string };

export type WorkbenchNote = { text: string; at: number };

export type WorkbenchContext = {
  activeProjectId?: string;
  activeProjectTitle?: string;
  /** The job's quote, when it has one. Quote figures are read from the register. */
  activeQuote?: WorkbenchQuoteRef;
  /** Said for this job but not on the quote: "make the screen vertical, last bay only". */
  notedChanges?: WorkbenchNote[];
  /** "Hold off sending." Nothing is sent from here anyway; this records the owner's word. */
  held?: boolean;
  /** The read-back of the last quote change saved by voice ("Nolan confirm"). */
  lastQuoteChange?: { readBack: string; at: number; undone?: true };
  lastActivityAt?: number;
  /** The last thing NOLAN said on the workbench, for the phone view. */
  lastReply?: string;
  /** "Two jobs fit … which one?" waiting on one short answer. */
  pendingChoice?: {
    options: WorkbenchChoiceOption[];
    askedAt: number;
    jobPhrase: string;
    explicit: boolean;
  };
};

export type WorkbenchDocument = {
  version: typeof WORKBENCH_DOCUMENT_VERSION;
  context: WorkbenchContext;
};

export class WorkbenchUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkbenchUnavailableError";
  }
}

export interface WorkbenchStore {
  read(): Promise<WorkbenchDocument>;
  /** Read, change and write as one locked step. */
  update(change: (doc: WorkbenchDocument) => WorkbenchDocument): Promise<WorkbenchDocument>;
}

export function emptyWorkbenchDocument(): WorkbenchDocument {
  return { version: WORKBENCH_DOCUMENT_VERSION, context: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function malformed(): never {
  throw new WorkbenchUnavailableError("The workbench record is malformed.");
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") malformed();
  return value;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!isFiniteNumber(value)) malformed();
  return value;
}

function parseContext(value: unknown): WorkbenchContext {
  if (!isRecord(value)) malformed();
  const context: WorkbenchContext = {};
  const activeProjectId = optionalString(value.activeProjectId);
  if (activeProjectId !== undefined) context.activeProjectId = activeProjectId;
  const activeProjectTitle = optionalString(value.activeProjectTitle);
  if (activeProjectTitle !== undefined) context.activeProjectTitle = activeProjectTitle;
  if (value.activeQuote !== undefined) {
    const quote = value.activeQuote;
    if (!isRecord(quote) || typeof quote.quoteId !== "string" || typeof quote.number !== "string") {
      malformed();
    }
    context.activeQuote = { quoteId: quote.quoteId, number: quote.number };
  }
  if (value.notedChanges !== undefined) {
    if (!Array.isArray(value.notedChanges)) malformed();
    context.notedChanges = value.notedChanges.map((note) => {
      if (!isRecord(note) || typeof note.text !== "string" || !isFiniteNumber(note.at)) malformed();
      return { text: note.text, at: note.at };
    });
  }
  if (value.held !== undefined) {
    if (typeof value.held !== "boolean") malformed();
    context.held = value.held;
  }
  if (value.lastQuoteChange !== undefined) {
    const change = value.lastQuoteChange;
    if (
      !isRecord(change) ||
      typeof change.readBack !== "string" ||
      !isFiniteNumber(change.at) ||
      (change.undone !== undefined && change.undone !== true)
    ) {
      malformed();
    }
    context.lastQuoteChange = {
      readBack: change.readBack,
      at: change.at,
      ...(change.undone ? { undone: true } : {}),
    };
  }
  const lastActivityAt = optionalNumber(value.lastActivityAt);
  if (lastActivityAt !== undefined) context.lastActivityAt = lastActivityAt;
  const lastReply = optionalString(value.lastReply);
  if (lastReply !== undefined) context.lastReply = lastReply;
  if (value.pendingChoice !== undefined) {
    const choice = value.pendingChoice;
    if (
      !isRecord(choice) ||
      !Array.isArray(choice.options) ||
      !isFiniteNumber(choice.askedAt) ||
      typeof choice.jobPhrase !== "string" ||
      typeof choice.explicit !== "boolean"
    ) {
      malformed();
    }
    context.pendingChoice = {
      options: choice.options.map((option) => {
        if (
          !isRecord(option) ||
          typeof option.projectId !== "string" ||
          typeof option.title !== "string"
        ) {
          malformed();
        }
        return { projectId: option.projectId, title: option.title };
      }),
      askedAt: choice.askedAt,
      jobPhrase: choice.jobPhrase,
      explicit: choice.explicit,
    };
  }
  return context;
}

/**
 * Strict structural check. Version 1 files (from the first #974 builds) kept
 * their own draft figures; those are dropped, and only the context is kept,
 * because figures now live only in the quote register.
 */
export function parseWorkbenchDocument(value: unknown): WorkbenchDocument {
  if (!isRecord(value) || (value.version !== 1 && value.version !== WORKBENCH_DOCUMENT_VERSION)) {
    throw new WorkbenchUnavailableError("The workbench record has an unknown version.");
  }
  if (!isRecord(value.context)) malformed();
  const legacy = value.version === 1;
  const raw = legacy
    ? {
        activeProjectId: value.context.activeProjectId,
        activeProjectTitle: value.context.activeProjectTitle,
        lastActivityAt: value.context.lastActivityAt,
        lastReply: value.context.lastReply,
      }
    : value.context;
  return { version: WORKBENCH_DOCUMENT_VERSION, context: parseContext(raw) };
}

export class JsonWorkbenchStore implements WorkbenchStore {
  private readonly lock: JsonFileLock;

  constructor(
    private readonly filePath: string = jarvisDataFile("jarvis-workbench.json"),
    lockTimeoutMs = 5000,
  ) {
    this.lock = new JsonFileLock(filePath, () => {}, lockTimeoutMs);
  }

  async read(): Promise<WorkbenchDocument> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return emptyWorkbenchDocument();
      }
      throw new WorkbenchUnavailableError("The workbench record could not be read.");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new WorkbenchUnavailableError("The workbench record is not valid JSON.");
    }
    return parseWorkbenchDocument(parsed);
  }

  async update(change: (doc: WorkbenchDocument) => WorkbenchDocument): Promise<WorkbenchDocument> {
    return this.lock.run(async () => {
      const next = parseWorkbenchDocument(change(await this.read()));
      await writePrivateJsonFile(this.filePath, next);
      return next;
    }, "workbench update");
  }
}

export class InMemoryWorkbenchStore implements WorkbenchStore {
  #doc: WorkbenchDocument = emptyWorkbenchDocument();

  async read(): Promise<WorkbenchDocument> {
    return structuredClone(this.#doc);
  }

  async update(change: (doc: WorkbenchDocument) => WorkbenchDocument): Promise<WorkbenchDocument> {
    const next = parseWorkbenchDocument(change(structuredClone(this.#doc)));
    this.#doc = structuredClone(next);
    return structuredClone(next);
  }
}
