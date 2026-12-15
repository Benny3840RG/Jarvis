/**
 * Durable record of the NOLAN job workbench: the working drafts and where the
 * conversation got to (active job, last activity, an open "which job?"
 * question). It is what lets "Nolan, where did we get to yesterday?" work after
 * a restart.
 *
 * One JSON document, written atomically under the shared file lock. A document
 * that cannot be read is never replaced or set aside: the workbench reports
 * itself unavailable and the file is left for the owner (no silent loss of
 * drafts).
 */
import { promises as fs } from "node:fs";
import { writePrivateJsonFile } from "../persistence/atomicJsonFile.js";
import { jarvisDataFile } from "../persistence/jarvisDataPaths.js";
import { JsonFileLock } from "../persistence/jsonFileLock.js";
import type { JobDraft } from "./jobDraft.js";

export const WORKBENCH_DOCUMENT_VERSION = 1 as const;

export type WorkbenchChoiceOption = { projectId: string; title: string };

export type WorkbenchContext = {
  activeProjectId?: string;
  activeProjectTitle?: string;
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
  drafts: JobDraft[];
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
  return { version: WORKBENCH_DOCUMENT_VERSION, context: {}, drafts: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function validDraftState(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value.scopeChanges)) return false;
  for (const change of value.scopeChanges) {
    if (!isRecord(change) || typeof change.text !== "string" || !isFiniteNumber(change.addedAt)) {
      return false;
    }
  }
  if (value.labour !== undefined) {
    const labour = value.labour;
    if (
      !isRecord(labour) ||
      !isFiniteNumber(labour.hours) ||
      !Number.isInteger(labour.rateCents) ||
      (labour.rateSource !== "spoken" && labour.rateSource !== "business-default")
    ) {
      return false;
    }
  }
  const materials = value.materials;
  if (!isRecord(materials)) return false;
  if (materials.status === "set") {
    if (!Number.isInteger(materials.amountCents)) return false;
  } else if (materials.status !== "pending") {
    return false;
  }
  if (!["unconfirmed", "exclusive", "inclusive"].includes(value.gst as string)) return false;
  return typeof value.held === "boolean";
}

/** Strict structural check. Throws on anything it does not recognise. */
export function parseWorkbenchDocument(value: unknown): WorkbenchDocument {
  if (!isRecord(value) || value.version !== WORKBENCH_DOCUMENT_VERSION) {
    throw new WorkbenchUnavailableError("The workbench record has an unknown version.");
  }
  if (!isRecord(value.context) || !Array.isArray(value.drafts)) {
    throw new WorkbenchUnavailableError("The workbench record is malformed.");
  }
  for (const draft of value.drafts) {
    if (
      !isRecord(draft) ||
      typeof draft.id !== "string" ||
      typeof draft.projectId !== "string" ||
      typeof draft.projectTitle !== "string" ||
      !Number.isInteger(draft.version) ||
      !validDraftState(draft.state) ||
      !Array.isArray(draft.history) ||
      !draft.history.every(
        (entry) =>
          isRecord(entry) &&
          Number.isInteger(entry.version) &&
          isFiniteNumber(entry.at) &&
          typeof entry.change === "string" &&
          validDraftState(entry.state),
      ) ||
      !isFiniteNumber(draft.createdAt) ||
      !isFiniteNumber(draft.updatedAt) ||
      (draft.promotion !== undefined &&
        (!isRecord(draft.promotion) ||
          typeof draft.promotion.quoteId !== "string" ||
          typeof draft.promotion.quoteNumber !== "string" ||
          !Number.isInteger(draft.promotion.revision) ||
          !Number.isInteger(draft.promotion.draftVersion) ||
          !isFiniteNumber(draft.promotion.at)))
    ) {
      throw new WorkbenchUnavailableError("A workbench draft is malformed.");
    }
  }
  return value as WorkbenchDocument;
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
      const next = change(await this.read());
      await writePrivateJsonFile(this.filePath, parseWorkbenchDocument(next));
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
