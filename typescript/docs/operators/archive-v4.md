# Archive v4 — core, memory and business record groups

Archive v4 is a **separate, additive** backup format. It does not replace
`npm run backup -- export|verify|restore`; those commands, and every v1/v2/v3
archive already on disk, keep working exactly as before.

Three of the six required groups are covered, read directly from JSON storage:

| Group             | Contents                                                                               | Source files                                                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`            | assistant state, tasks, reminders                                                      | `data/jarvis-state.json`                                                                                                                                                                                                                       |
| `memory`          | builds, build logs, upgrades, assets, preferences                                      | `data/jarvis-builds.json`, `data/jarvis-build-logs.json`, `data/jarvis-upgrades.json`, `data/jarvis-assets.json`, `data/jarvis-preferences.json`                                                                                               |
| `businessRecords` | clients, properties, projects, quotes, invoices, enquiries, errands, business settings | `data/jarvis-clients.json`, `data/jarvis-properties.json`, `data/jarvis-projects.json`, `data/jarvis-quotes.json`, `data/jarvis-invoices.json`, `data/jarvis-enquiries.json`, `data/jarvis-errands.json`, `data/jarvis-business-settings.json` |

`notesAndEvidence`, `orchestration` and `quoteAggregate` are **not covered
by `export-v4`**, so **every archive written today is `completeness: partial`**
and is refused by the full-recovery restore path. That is the honest state, not
an exclusion: the manifest lists the three groups as absent and claims no
recovery method for them. Separate isolated adapters can restore a fail-closed
subset of notes/evidence rows (including blocked denial-decision receipts) and
of terminal orchestration history into an empty Convex database. Those adapters
do not mark the archive groups present. Restoring a denial-decision receipt does
not renew an approval, reactivate a lease, or authorise execution.

Coverage is now the _only_ thing standing between an archive and `complete`.
Every archive `export-v4` writes has already been restored into an isolated
directory and read back, and carries the resulting per-group digests in
`manifest.verification`. When the remaining three groups land, archives become
`complete` on their own — nothing further has to be switched on. Until then,
`verify-v4` and `restore-v4 --allow-partial` report which groups were verified
alongside which are absent.

## Commands

```
npm run backup -- export-v4 <file>
npm run backup -- verify-v4 <file>
npm run backup -- restore-v4 <file> <empty-destination-dir> [--allow-partial] [--resume]
```

- **`export-v4`** captures both groups under one coordinated set of file locks,
  held for the whole read, so no writer can change one file after another has
  been captured. It refuses to write over an existing file, and writes `0600`.
- **`verify-v4`** materialises the archive into a throwaway directory and runs
  the same two-way verification a real restore runs, then removes it. It never
  reads or writes live storage.
- **`restore-v4`** materialises the archive into a directory it creates itself.

`PERSISTENCE_PROVIDER` must select `json`. Under `convex` the export refuses
rather than writing an archive that omits the data actually in use. Settings →
Persistence shows that refusal and labels v4 **Partial / JSON-only**. It wraps
these commands; it does not add another recovery path. See
[persistence settings](persistence-settings.md).

## What "strict and lossless" means here

The runtime stores are deliberately forgiving: they quarantine a malformed file,
skip an invalid row and default a missing timestamp. A backup that did the same
would silently produce a smaller, different dataset than the source. The v4
readers therefore **abort the whole capture** on:

- malformed JSON (and, unlike the stores, they leave the file where it is),
- an unsupported document version, an unknown field, or a missing array,
- an invalid record, a duplicate id within a collection,
- a symlinked source file.

Only a file that has genuinely never been created is reported as empty. Ids,
timestamps and array order are preserved verbatim — nothing is renumbered,
re-sorted or re-stamped.

## What an archive does not hold

Every v4 manifest lists one standing exclusion: `data/jarvis-workbench.json`, the NOLAN job workbench's working context (which job and quote, change notes not yet on the quote, a hold, the last saved change; see [workbench.md](workbench.md)). It holds no quote figures: those are in the quote register. No archive group carries it yet. To keep it, copy that file alongside the archive. Otherwise, after a restore say `Nolan, what did we settle on for …` the job again. An exclusion does not change `completeness`.

## Derived values must agree with their inputs

Quote and invoice totals are recomputed from line items on every read, and an
invoice's `status` is partly derived from its payments. A stored value that no
longer matches its inputs is therefore not recoverable data — the runtime
silently replaces it on load, so an archive that carried it could never round
trip.

Each business domain is read twice for this reason: once by the strict reader
and once through its own ordinary store. The two must agree exactly. Any value
the runtime would change on load — a drifted quote total, an
un-deduplicated hazard list, a row the store would skip because its id is not a
string — fails the capture by name rather than producing an archive that cannot
be restored faithfully.

## References the source itself cannot resolve

No business domain guards or cascades a deletion: removing a client leaves its
properties, projects, quotes, invoices and enquiries in place, and nothing
validates the id when they are created. Deleting a build likewise does not
cascade to its logs and upgrades, and nothing enforces that dependency either.
A record whose referent is gone is a **legal state of live data**, not
corruption. Refusing to capture it would make the backup unusable after an
ordinary deletion, and would lose rows that are still authoritative.

Such rows are therefore captured verbatim and the broken edge is recorded in the
manifest's `unresolvedReferences`, printed by every command:

```
2 reference(s) in the source do not resolve. They are captured as-is, not repaired:
  buildLogs/log-1.buildId -> builds/build-deleted (missing)
  projects/project-1.clientId -> clients/client-deleted (missing)
```

The edges checked are `properties.clientId`, `projects.clientId`,
`projects.propertyId`, `quotes.clientId`, `quotes.projectId`,
`invoices.clientId`, `invoices.projectId`, `invoices.quoteId`,
`enquiries.clientId`, `enquiries.propertyId`, `enquiries.convertedProjectId`,
`errands.projectId`, `buildLogs.buildId` and `upgrades.buildId`.

This does not change `completeness`, which describes group coverage rather than
the source's own consistency. What the archive does guarantee is that it never
_introduces_ a broken edge: the list is re-derived from the data read back off
disk during restore verification and compared against the manifest's, so an
archive cannot understate a broken edge it carries or claim one it does not.

## Restore semantics

`restore-v4` never merges and never overwrites. It classifies the destination
before writing anything, and each condition is refused by name:

| Destination                                                 | Result                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------- |
| does not exist                                              | reserved with an exclusive `mkdir`, restore proceeds     |
| holds a **completed** restore                               | refused — restoring again would overwrite recovered data |
| holds an **interrupted** restore of **this** archive        | refused, naming `--resume` as the recovery               |
| holds an **interrupted** restore of a **different** archive | refused                                                  |
| exists but was **not** written by a restore                 | refused, never touched                                   |
| a symbolic link                                             | refused                                                  |
| overlaps the live Jarvis data directory                     | refused                                                  |

After writing, both readers must agree: every document is re-read strictly _and_
through a fresh ordinary runtime store, and any difference fails the restore
rather than reporting success.

The restored directory also carries a copy of the archive's `manifest.json`, so
it is self-describing and a partial restore cannot later be mistaken for a
recovery image.

### Interrupted restores are recoverable

Two markers make an interruption a named, recoverable condition rather than a
directory an operator has to reason about:

- `.jarvis-archive-v4-in-progress.json` is written **before the first document**
  and removed **only after** the restore has verified and completed. It records
  the archive's fingerprint and every file the restore intends to write.
- `.jarvis-archive-v4-complete.json` is written **last**, after verification
  passes.

So a failure at _any_ point — including after every document is on disk and
correct, but before the completion marker — leaves a directory that is
unmistakably incomplete and says so.

```
npm run backup -- restore-v4 archive.json /srv/restore --allow-partial --resume
```

`--resume` validates every existing output file against the exact bytes derived
from the archive, retains matching files, and writes only missing files:

- The expected filenames and serialization come from the **archive**, not from
  the marker. A forged marker cannot expand that scope.
- Any unexpected entry, non-regular or hard-linked file, non-private permissions, changed bytes or truncated output makes
  resume refuse before writing anything. Existing data and manifest files are
  never deleted during resume. Preserve and inspect refused output; use a fresh
  isolated destination when the incomplete files cannot be verified.
- The marker must identify this same archive and its exact planned file list, and pass the same private-file and byte checks. Retained files must be owner-readable with no group/other access, matching the existing secure token-store policy. Fresh files are created with mode `0600`.
- Live-directory exclusion compares both lexical and physical paths, resolving
  existing ancestors so symlink aliases cannot conceal overlap. Dangling symlinks
  in either path are refused before destination creation, including ancestor links.

Keep the destination and its ancestors exclusive to this restore until verification
finishes. These checks do not protect against another process concurrently changing
the filesystem under the restore.

Recovery is always an explicit operator decision — a plain retry never resumes
silently.

### Proving it

`npm run restore-drill` runs the whole interrupted-restore matrix and prints a
recorded result table: for each of the fourteen files, it interrupts the restore
after that file, then checks the destination was left incomplete, that a plain
retry is refused, that `--resume` completes, and that the recovered directory is
**byte-identical** to an uninterrupted restore of the same archive. It also
checks the source dataset is unchanged.

The drill builds its own dataset, captures its own archive and works entirely
inside a temporary directory it creates and removes. It never reads the live
Jarvis data directory and performs no external effect, so it is safe to run in
any clean development environment.

### External effects

An ordinary v4 restore (`restore-v4`) performs **no external effect at all**: it writes JSON documents
into the directory it reserved and nothing else — no network call, no message, no
approval, no lease. Duplicate external effects are therefore not merely avoided
but impossible at this stage. That changes when orchestration state and delivery
receipts arrive; the inertness rules for those (a restored receipt must not renew
an approval, reactivate a lease, or authorise execution) apply then. The [Local V1](#local-v1) restore path is different: it also invokes an isolated Convex restore action, described below with its own markers and reconciliation rules.

### Business settings

Business settings are a single object rather than a collection, and "the file has
never been written" is a real state distinct from "written with default values" —
the store synthesises defaults on read either way. A source with no settings file
is captured as `businessSettings: null` (manifest count `0`), and restore writes
no settings file, so the restored deployment reads exactly the same defaults.

### `--allow-partial`

Because this stage always produces a partial archive, `restore-v4` needs
`--allow-partial` to materialise one. That flag is an acknowledgement that the
result is a **staged development restore, not a recovery**. Without it the
full-recovery path refuses, naming the absent groups.

## Local V1

A new Local V1 capture explicitly records `present` or `absent` for the owner
decision ledger. For `present`, the capture directory carries byte-identical
`jarvis-owner-decisions.jsonl` and
`jarvis-owner-decisions.jsonl.checkpoint.json` files. The archive manifest binds
the ledger SHA-256, checkpoint SHA-256, and record count. Capture opens source
files read-only without following symbolic links and refuses a damaged ledger.
These captures use contract version `jarvis-archive-v4:2`, which requires the
ledger claim even when it says `absent`. Removing the claim makes verification
and restore refuse the archive. Version `:1` archives written before this
feature remain readable as `not-captured`.
For initial PR #806 captures that still used `:1`, a missing claim is refused
when ledger sidecars remain or a Local V1 capture timestamp is at or after the
exact #806 merge. A `:1` capture with no ledger claim and no reliable provenance
must not be presented as proof that no ledger existed.
The capture caller supplies the ledger directory explicitly as
`ownerDecisionLedgerDirectory`; for the runtime this is `JARVIS_DATA_DIR`,
the directory used by `jarvisDataFile`, even if business JSON files live elsewhere.
The directory must exist; a real empty directory records `absent`.
Verification rechecks the digests, record count, hash chain and checkpoint.
The isolated restore creates both files with mode `0600` only in a new JSON
directory with neither file already present; it refuses overwrite or merge.
The checkpoint and ledger are listed in the JSON restore's in-progress marker.
Verified sidecar extras cannot claim the manifest, restore markers, or any JSON
document filename, including a document absent from a particular archive.
It writes the checkpoint first, so interruption before the ledger write leaves
an incomplete, unusable restore. An explicit `resume` checks retained bytes,
file type and private mode against the archive before writing the missing file;
plain retry refuses the directory.
The isolated Convex restore action runs before the JSON completion marker is
written. Immediately before invoking it, restore durably writes
`.jarvis-local-v1-action-started.json` in the isolated JSON destination. If the
action returns an error, succeeds but JSON completion fails, or the process dies,
the action's outcome is ambiguous. The action-started and in-progress markers
remain; automatic resume refuses the directory and requires operator
reconciliation. An interruption before the action-started marker is written can
be explicitly resumed after the capture bytes and retained JSON files are
verified. The resume identity includes the archive, both Convex sidecars, PDF
blob bytes, ledger pair, and target identity, so changed capture inputs cannot
be substituted during a retry. Do not delete an ambiguous destination as a
cleanup step or infer that the injected action did not write anything.
After JSON completion is durable, restore removes the action-started marker.
If cleanup is interrupted, an explicit retry recognizes the retained marker as
historical only when its fingerprint, the completion marker, and every restored
file exactly match the capture and the in-progress marker is absent. It reports
the destination as already completed without replaying the isolated action.
Changed or symlinked markers remain ambiguous and require reconciliation.
For `absent`, restore creates neither file. Older archives with no ledger section
remain readable and restore as before, reporting `not-captured` rather than
`absent`. Neither case silently starts a new ledger. Decisions made after capture
and all approval or service tokens remain outside the archive. The isolated proof
compares restored ledger and checkpoint bytes with the capture and accepts later
source ledger appends while requiring the captured bytes to remain its prefix.
Proof uses the explicitly supplied `ownerDecisionLedgerDirectory` for that
source check, including a fresh absence check when capture recorded `absent`.
An absent claim requires that source directory still to exist as a directory;
an unavailable source cannot prove absence.

Business JSON stays in the checkout that started the process: `typescript/data/`
holds `jarvis-clients.json`, properties, projects, the flat quote register,
invoices, enquiries, errands, and business settings. Those files are not rows on
the Convex deployment. Tasks, reminders, assistant state, builds, logs, upgrades,
assets, preferences, and the quote lifecycle are Convex when
`PERSISTENCE_PROVIDER=convex`.

Archive v4 full recovery is still refused. A partial archive, including a Local
V1 capture, stays `completeness: partial`. `--allow-partial` does not make it a
recovery.

The Local V1 gate is `proveLocalV1Recovery`. It calls `restoreLocalV1Archive`
into a new JSON directory and an injected empty database, then requires two
calls to the injected reader to return the same non-empty ids. The restore
result maps tasks, reminders, and builds. Build logs and upgrades are stored
against the new build id. Assets and preferences are restored with their
fields and are not included in those maps. `liveDirectory` must be the restore
live data directory. A node test opens two HTTP apps on scratch stores. A
separate harness, `readRestartedProcess`, spawns `src/http/main.ts`, GETs a
client, a task, and a build, kills that process, spawns it again, and requires
those three bodies to match. That default stays JSON-only and leaves the quote
unrecovered. The same harness can be pointed at an isolated Convex URL. That
mode passes the caller-supplied `JARVIS_DELIVERY_RUNTIME_TOKEN` to the child.
It refuses the configured `CONVEX_URL` by host and port, ignoring scheme and
treating localhost, `127.0.0.1`, `::1`, and IPv4-mapped loopback as the same
address, including a trailing dot or `%2e`. It also refuses any host under
`.convex.cloud` or `.convex.site`. It then GETs and compares the quote.
HUD snapshot and brief tasks and reminders use the public HTTP shape.
A direct-create receipt restores only when its entity carries the same key
and fingerprint, or when the archive tombstones that receipt. Quote and
receipt rows are stored as `jarvis-cli`. Quote GET across a real restarted
process is **PROVEN** on host at main `2d34a741` with an isolated self-hosted
convex-local-backend on `127.0.0.1` (never the shared dev deployment).
Evidence: host `~/lv1-01/restart-proof.md`, quote body sha256 `c7fd9977…dbb8`.
That run needed workarounds. A host re-proof of `990bd8c2` passed capture,
restore, field fidelity, quote sha256 equality, and tombstoned replay refusal,
and the restart step failed because the child was not given the delivery
token. The harness now passes that token. The host repeated the full
capture, isolated restore and two-process restart at `ca7f256f` on 21 Nov
2026, and it passed on the synthetic Gate B data set (host
`~/lv1-01/recovery-proof-ca7f256f.md`). That is evidence, not acceptance. `npm run commission:local-v1-recovery` drives that restart step: it reads
`JARVIS_LV1_ISOLATED_CONVEX_URL` (a loopback backend, refused if it is the
configured `CONVEX_URL` or a cloud host; DNS names beginning with `127.` are not loopback literals), `JARVIS_DELIVERY_RUNTIME_TOKEN`, the
restored `JARVIS_LV1_JSON_DIR`, and the representative ids, runs the proof, and
writes an evidence file named for the source SHA (default
`~/lv1-01/restart-proof-<sha>.md`) with the quote body sha256. The evidence
writer runs on Linux only, and the output path is checked before the proof
starts: an existing file, or a path inside live or restored data, is refused
before any process is launched. The evidence directory must already exist
(`mkdir -p ~/lv1-01` for the default path); the writer never creates
directories, so a refused write leaves nothing behind. The writer re-checks after writing that the
output directory has not been moved under live or restored data, and removes the
file if it has. It cannot detect a move made after that last check, so do not
rename or relocate the evidence directory while the proof runs. An absent optional `CONVEX_URL` is recorded as N/A;
a failed refusal check cannot pass the proof. Configured Convex-hosted targets
are refused by the same existing harness guard and count as a successful refusal
probe, never as permission to contact that deployment. `JARVIS_LV1_LIVE_DIR` overrides
the live directory; otherwise the environment-loaded `JARVIS_DATA_DIR` is used.
Live and restored JSON roots must be physically separate: equality, containment
and symlink aliases are rejected before invoking the restart runner.
Evidence output must be a new file outside the live and restored JSON directories
(including symlink aliases); existing files are never overwritten. Set
`JARVIS_LV1_EVIDENCE_FILE` to choose a fresh output path for repeat runs.
It automates only the restart proof; capture, restore,
reread, and the Convex-function rollback assertions stay operator steps, listed
unchecked in that file. The driver clears no gate — it is evidence, not
acceptance. This gate does not write the live data
directory and it does not construct a client from the configured `CONVEX_URL`.
`completeness` stays `partial`. `assertRecoverable` still throws. This is not
a recovery.

Classic `npm run backup -- restore` writes the live provider selected by
`PERSISTENCE_PROVIDER`. That command is not the Local V1 gate.
