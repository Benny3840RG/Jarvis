import fs, { constants as fsConstants, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  LOCAL_V1_LEDGER_CONTRACT_VERSION,
  ArchiveManifestError,
  buildManifest,
  groupChecksum,
  parseManifest,
  sortUnresolvedReferences,
  VERIFICATION_METHOD,
  type ArchiveGroupEntry,
  type ArchiveExclusion,
  type ArchiveManifest,
  type ArchiveUnresolvedReference,
  type ArchiveVerifiedGroup,
  type LocalV1OwnerDecisionLedger,
} from "../archiveManifest.js";
import { StrictBackupError } from "../strictValues.js";
import { overLimitAdvice, resolveMaxArchiveBytes } from "./limits.js";
import { verifyLocalV1Ledger } from "./localV1Ledger.js";
import { businessUnresolvedReferences, type BusinessRecordsPayload } from "./businessSource.js";
import { memoryUnresolvedReferences } from "./jsonSource.js";
import type { CoreGroupPayload, JsonCapture, MemoryGroupPayload } from "./jsonSource.js";

/** Schema version of each group payload shape, independent of the contract version. */
export const CORE_GROUP_SCHEMA_VERSION = 1;
export const MEMORY_GROUP_SCHEMA_VERSION = 1;
export const BUSINESS_RECORDS_GROUP_SCHEMA_VERSION = 1;

export type ArchiveV4 = {
  manifest: ArchiveManifest;
  groups: {
    core?: CoreGroupPayload;
    memory?: MemoryGroupPayload;
    businessRecords?: BusinessRecordsPayload;
  };
};

/**
 * Files Jarvis keeps that no archive group captures yet, recorded in every v4
 * manifest so an archive never silently omits them (contract §4: an exclusion
 * must carry its recovery method).
 */
export const STANDING_EXCLUSIONS: readonly ArchiveExclusion[] = Object.freeze([
  Object.freeze({
    subject:
      "data/jarvis-workbench.json (NOLAN job workbench working context: which job and quote, change notes, hold, last saved change)",
    reason:
      "No archive group carries it yet. It is working context only; every quote figure lives in the quote register.",
    recoveryMethod:
      "Copy data/jarvis-workbench.json alongside the archive, or say 'what did we settle on for' the job after a restore: quote figures live in the quote register and job records are restored from this archive.",
  }),
]);

/** Group names this stage knows how to carry a payload for. */
type PayloadGroup = keyof ArchiveV4["groups"];

function coreEntry(payload: CoreGroupPayload): ArchiveGroupEntry {
  return {
    group: "core",
    schemaVersion: CORE_GROUP_SCHEMA_VERSION,
    counts: {
      stateKeys: Object.keys(payload.state).length,
      tasks: payload.tasks.length,
      reminders: payload.reminders.length,
    },
    checksum: groupChecksum(payload),
    consistentSnapshot: true,
  };
}

function memoryEntry(payload: MemoryGroupPayload): ArchiveGroupEntry {
  return {
    group: "memory",
    schemaVersion: MEMORY_GROUP_SCHEMA_VERSION,
    counts: {
      builds: payload.builds.length,
      buildLogs: payload.buildLogs.length,
      upgrades: payload.upgrades.length,
      assets: payload.assets.length,
      preferences: payload.preferences.length,
    },
    checksum: groupChecksum(payload),
    consistentSnapshot: true,
  };
}

function businessRecordsEntry(payload: BusinessRecordsPayload): ArchiveGroupEntry {
  return {
    group: "businessRecords",
    schemaVersion: BUSINESS_RECORDS_GROUP_SCHEMA_VERSION,
    counts: {
      clients: payload.clients.length,
      properties: payload.properties.length,
      projects: payload.projects.length,
      quotes: payload.quotes.length,
      invoices: payload.invoices.length,
      enquiries: payload.enquiries.length,
      errands: payload.errands.length,
      // 0 distinguishes "settings have never been written, the runtime
      // synthesises defaults" from 1, "these exact settings were stored".
      businessSettings: payload.businessSettings === null ? 0 : 1,
    },
    checksum: groupChecksum(payload),
    consistentSnapshot: true,
  };
}

/**
 * Assembles a v4 archive from a JSON capture. Groups are marked
 * `consistentSnapshot: true` when `captureJsonGroups` held every covered
 * file's lock for the whole read. A capture that reads business files and
 * Convex separately passes `consistentSnapshot: false`. Groups this stage
 * does not implement are simply absent, which makes the manifest `partial`.
 */
export function buildArchiveV4(
  capture: JsonCapture,
  createdAt: Date,
  options?: {
    consistentSnapshot?: boolean;
    blobs?: ArchiveManifest["blobs"];
    localV1OwnerDecisionLedger?: LocalV1OwnerDecisionLedger;
  },
): ArchiveV4 {
  const consistentSnapshot = options?.consistentSnapshot ?? true;
  return {
    manifest: buildManifest({
      createdAt,
      groups: [
        { ...coreEntry(capture.core), consistentSnapshot },
        { ...memoryEntry(capture.memory), consistentSnapshot },
        { ...businessRecordsEntry(capture.businessRecords), consistentSnapshot },
      ],
      blobs: options?.blobs,
      exclusions: STANDING_EXCLUSIONS.map((exclusion) => ({ ...exclusion })),
      localV1OwnerDecisionLedger: options?.localV1OwnerDecisionLedger,
      unresolvedReferences: unresolvedReferencesFor(capture),
    }),
    groups: {
      core: capture.core,
      memory: capture.memory,
      businessRecords: capture.businessRecords,
    },
  };
}

/**
 * Records a completed verification pass against a capture, producing the archive
 * that may finally claim to be a recovery image.
 *
 * The manifest is rebuilt through `buildManifest` rather than patched, so
 * `completeness` is re-derived from the coverage and evidence now present. This
 * function cannot make an archive complete on its own: hand it evidence that
 * does not match the group checksums and `buildManifest` rejects it; hand it
 * evidence covering only some required groups and the result stays partial.
 */
export function sealVerifiedArchive(
  archive: ArchiveV4,
  verifiedGroups: readonly ArchiveVerifiedGroup[],
  verifiedAt: Date,
): ArchiveV4 {
  const manifest = buildManifest({
    contractVersion: archive.manifest.contractVersion,
    createdAt: new Date(archive.manifest.createdAt),
    groups: archive.manifest.groups,
    dependencies: archive.manifest.dependencies,
    exclusions: archive.manifest.exclusions,
    blobs: archive.manifest.blobs,
    localV1OwnerDecisionLedger: archive.manifest.localV1OwnerDecisionLedger,
    unresolvedReferences: archive.manifest.unresolvedReferences,
    verification: {
      verifiedAt: verifiedAt.toISOString(),
      method: VERIFICATION_METHOD,
      groups: [...verifiedGroups],
    },
  });
  return { manifest, groups: archive.groups };
}

/**
 * The single derivation of an archive's unresolved references, used both when
 * building a manifest and when re-deriving from restored data to check that the
 * manifest was not overstated or understated.
 */
export function unresolvedReferencesFor(groups: ArchiveV4["groups"]): ArchiveUnresolvedReference[] {
  return sortUnresolvedReferences([
    ...(groups.memory ? memoryUnresolvedReferences(groups.memory) : []),
    ...(groups.businessRecords ? businessUnresolvedReferences(groups.businessRecords) : []),
  ]);
}

function verifyChecksums(archive: ArchiveV4): void {
  for (const entry of archive.manifest.groups) {
    const payload = archive.groups[entry.group as PayloadGroup];
    if (payload === undefined) {
      throw new StrictBackupError(
        `Archive manifest lists group "${entry.group}" but the archive carries no payload for it.`,
      );
    }
    const actual = groupChecksum(payload);
    if (actual !== entry.checksum) {
      throw new StrictBackupError(
        `Archive group "${entry.group}" checksum mismatch: manifest says ${entry.checksum}, content hashes to ${actual}.`,
      );
    }
  }
  for (const present of Object.keys(archive.groups)) {
    if (!archive.manifest.groups.some((entry) => entry.group === present)) {
      throw new StrictBackupError(
        `Archive carries a payload for group "${present}" that its manifest does not list.`,
      );
    }
  }
}

/**
 * Strict archive parse: the manifest must be self-consistent (see
 * `parseManifest`), every listed group must have a payload, every payload must
 * be listed, and every group checksum must match its content.
 */
export function parseArchiveV4(value: unknown): ArchiveV4 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new StrictBackupError("Archive must be an object.");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "manifest" && key !== "groups") {
      throw new StrictBackupError(`Archive has an unsupported field "${key}".`);
    }
  }
  let manifest: ArchiveManifest;
  try {
    manifest = parseManifest(record.manifest);
  } catch (error: unknown) {
    if (error instanceof ArchiveManifestError) throw new StrictBackupError(error.message);
    throw error;
  }
  if (typeof record.groups !== "object" || record.groups === null || Array.isArray(record.groups)) {
    throw new StrictBackupError("Archive groups must be an object.");
  }
  const archive: ArchiveV4 = { manifest, groups: record.groups as ArchiveV4["groups"] };
  verifyChecksums(archive);
  return archive;
}

function serialize(archive: ArchiveV4, limit: number): string {
  const body = `${JSON.stringify(archive, null, 2)}\n`;
  const bytes = Buffer.byteLength(body, "utf8");
  if (bytes > limit) {
    throw new StrictBackupError(
      `Archive would be ${String(bytes)} bytes. ${overLimitAdvice(limit)}`,
    );
  }
  return body;
}

export async function writeArchiveV4File(
  filePath: string,
  archive: ArchiveV4,
  maxBytes = resolveMaxArchiveBytes(),
): Promise<void> {
  verifyChecksums(archive);
  const body = serialize(archive, maxBytes);
  const target = path.resolve(filePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.access(target, fsConstants.F_OK).then(
    () => {
      throw new StrictBackupError(`Archive target already exists: ${target}`);
    },
    (error: unknown) => {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    },
  );
  const tempPath = path.join(path.dirname(target), `.${path.basename(target)}.tmp-${randomUUID()}`);
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(tempPath, "wx", 0o600);
    await handle.writeFile(body, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    // `link` — not the `access` probe above — is what actually makes this
    // exclusive: it fails rather than replacing an existing target, so a file
    // created between the probe and here is never overwritten.
    try {
      await fs.link(tempPath, target);
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        throw new StrictBackupError(`Archive target already exists: ${target}`);
      }
      throw error;
    }
  } finally {
    await handle?.close().catch(() => undefined);
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

export async function readArchiveV4File(
  filePath: string,
  maxBytes = resolveMaxArchiveBytes(),
): Promise<ArchiveV4> {
  const target = path.resolve(filePath);
  const linkStat = await fs.lstat(target);
  if (linkStat.isSymbolicLink()) {
    throw new StrictBackupError(`Archive path must not be a symbolic link: ${target}`);
  }
  let handle: FileHandle | undefined;
  let raw: string;
  try {
    handle = await fs.open(target, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile()) throw new StrictBackupError(`Archive path is not a file: ${target}`);
    if (stat.size > maxBytes) {
      throw new StrictBackupError(
        `Archive ${target} is ${String(stat.size)} bytes. ${overLimitAdvice(maxBytes)}`,
      );
    }
    raw = await handle.readFile("utf8");
  } finally {
    await handle?.close().catch(() => undefined);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error: unknown) {
    throw new StrictBackupError(
      `Archive is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const archive = parseArchiveV4(parsed);
  const directory = path.dirname(target);
  const exists = async (name: string): Promise<boolean> =>
    fs.lstat(path.join(directory, name)).then(
      () => true,
      (error: unknown) => {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
        throw error;
      },
    );
  // PR #806 initially wrote Local V1 captures with the older v4:1 contract.
  // A post-merge capture without its ledger claim cannot be treated as a
  // pre-feature archive merely because that field was removed. This date is
  // the exact merge boundary, not an estimate of runtime state.
  if (
    archive.manifest.contractVersion !== LOCAL_V1_LEDGER_CONTRACT_VERSION &&
    archive.manifest.localV1OwnerDecisionLedger === undefined &&
    ((await exists("jarvis-owner-decisions.jsonl")) ||
      (await exists("jarvis-owner-decisions.jsonl.checkpoint.json")) ||
      (Date.parse(archive.manifest.createdAt) >= Date.parse("2026-11-13T00:05:34.000Z") &&
        (await exists("convex-s6.json"))))
  ) {
    throw new StrictBackupError(
      "Local V1 archive created after owner-ledger capture began requires localV1OwnerDecisionLedger.",
    );
  }
  if (archive.manifest.localV1OwnerDecisionLedger !== undefined) {
    await verifyLocalV1Ledger(path.dirname(target), archive.manifest.localV1OwnerDecisionLedger);
  }
  return archive;
}
