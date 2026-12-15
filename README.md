# Jarvis

[![TypeScript checks](https://github.com/Benny3840RG/Jarvis/actions/workflows/typescript.yml/badge.svg?branch=main)](https://github.com/Benny3840RG/Jarvis/actions/workflows/typescript.yml)
[![Python checks](https://github.com/Benny3840RG/Jarvis/actions/workflows/python-app.yml/badge.svg?branch=main)](https://github.com/Benny3840RG/Jarvis/actions/workflows/python-app.yml)

Jarvis is a local command-line assistant with durable JSON or Convex persistence.

The maintained application is the TypeScript CLI in `typescript/`. The root Python package is the original local-notes prototype; it is retained only for reference and does not share data, commands, tests, or persistence with the maintained application. See [Scaffold and runtime boundaries](typescript/docs/architecture/scaffold-and-runtime-boundaries.md).

Operational runbooks live in [`docs/operations/`](docs/operations/).

## Legacy Python prototype

This entry point is not part of the maintained TypeScript/Convex runtime. Use it only to read or migrate notes previously stored in `~/.jarvis/notes.jsonl`.

### Python quick start

```bash
cd Jarvis
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
jarvis status
jarvis checklist
jarvis note "Measure Kirsten hedge access and green waste volume"
jarvis notes
```

### Python commands

| Command              | What it does                                       |
| -------------------- | -------------------------------------------------- |
| `jarvis status`      | Checks the app can run and shows storage path.     |
| `jarvis checklist`   | Prints a practical daily trade/business checklist. |
| `jarvis note "text"` | Saves a timestamped local note.                    |
| `jarvis notes`       | Lists saved notes.                                 |

Local Python notes are stored in `~/.jarvis/notes.jsonl`.

## Maintained TypeScript CLI

Node.js 24 is the supported runtime. `typescript/.nvmrc` is the source of truth for local
development and CI, while `package.json` rejects unsupported major versions.

```bash
cd typescript
nvm use
npm ci
npm start
```

Durable commands are deliberately explicit:

```text
task add <title>
task list
task update <id> --title <title> [--category <category>]
task complete <id>
task remove <id>
reminder add <title> --due <when>
reminder list
reminder update <id> [--title <title>] [--due <when> | --clear-due]
reminder remove <id>
```

Update flags may be supplied in either order. At least one supported flag is required, duplicate or unknown flags are rejected, and `--due` cannot be combined with `--clear-due`. Fuzzy phrases containing `task` or `remind` do not write data. Jarvis prints the supported command syntax instead.

### Quoting

```bash
cd typescript
npm run quote:create
npm run quotes:list
npm run quotes:show -- <quoteNumber>
```

`quote:create` is an interactive terminal wizard: it asks for client name, property address, and project title, then repeatedly offers to add a line item (description plus amount inc GST) and, at the end, optional free-form notes. The quote number is auto-allocated, the issue date defaults to today, the quote is valid 30 days, and the deposit is 30% — none of these are prompted for or overridable from the command line. The rendered quote is always printed at the end, even if saving it failed; a save failure is reported but never hides or replaces the quote already shown.

`quotes:list` prints the 20 most recently saved quotes (number, client, project, total inc GST, issue date). `quotes:show -- <quoteNumber>` prints one saved quote's full rendered text, or a not-found message if that number doesn't exist.

Quotes are JSON-only for now: these three commands always use `typescript/data/jarvis-quotes.json` regardless of `PERSISTENCE_PROVIDER` — there is no Convex-backed quote store yet. The classic `npm run backup -- export` archive does not include quotes; archive v4 (`npm run backup -- export-v4`) does (see **Business records and archive v4** below).

### Search (Perplexity)

```bash
cd typescript
npm run search -- "<query>"
```

Calls Perplexity's chat completions API and prints the answer, followed by a `Sources:` list of citation URLs (omitted when there are none). Requires `PERPLEXITY_API_KEY` in the environment. Optional overrides: `PERPLEXITY_MODEL` (default `sonar`) and `PERPLEXITY_TIMEOUT_MS` (default `30000`, must be an integer from 1000 to 300000).

### Operator API contract

The versioned implementation contract for Jarvis's HTTP and private ChatGPT App adapters is
[`typescript/openapi/jarvis.openapi.json`](typescript/openapi/jarvis.openapi.json). The
maintained TypeScript CLI remains available. The HTTP adapter implements liveness, authenticated
help, provider/Z-State status, Totality reasoning, staged memory and tool-action approvals,
durable tasks and reminders, plus provider-neutral backup operations. The private development
preview now implements a stateless Streamable HTTP MCP endpoint and versioned operator-console
widget for the operations explicitly marked as MCP-exposed.

Start the local-only HTTP service after configuring `JARVIS_SERVICE_TOKEN` in `.env.local`:

```bash
cd typescript
npm run start:http
```

It listens on `127.0.0.1:3000` by default. See
[`typescript/docs/operators/http-api.md`](typescript/docs/operators/http-api.md) for endpoint,
security, status, and configuration details.

### Controlled ChatGPT preview

Start the commissioned Jarvis HTTP service and private MCP preview together:

```bash
cd typescript
npm run start:preview
```

The MCP endpoint binds to `127.0.0.1:8787/mcp` by default and injects the Jarvis service token
server-side. The model, widget and tool arguments never receive it. Callers must send their own
`Authorization: Bearer <JARVIS_MCP_BEARER_TOKEN>`; the adapter refuses to start without that token
unless `JARVIS_MCP_AUTH=none` is set explicitly. See
[`typescript/docs/operators/chatgpt-preview.md`](typescript/docs/operators/chatgpt-preview.md)
for the local runbook, Developer Mode connection steps, remote-binding guard and scope limits.

Validate the OpenAPI 3.1 document with the same zero-warning gate used by CI:

```bash
cd typescript
npm run openapi:lint
```

### Live-work terminal monitor

```bash
cd typescript
npm run monitor                    # full-screen, refreshes every 5s
npm run monitor -- --once          # print one frame and exit (pipe-friendly)
npm run monitor -- --interval 2 --no-color --width 100
npm run dev:live-work              # same flags, but also starts/reuses the HTTP runtime for you
```

`monitor` is the terminal twin of the browser Live Work HUD: it polls the same
authenticated `GET /api/v1/development/live-work` endpoint (`JARVIS_API_BASE_URL` +
`JARVIS_SERVICE_TOKEN` from `.env.local`) that `npm run start:http` serves, so that
service must already be running and reachable. `dev:live-work` removes that step —
it reuses an already-running HTTP runtime if the route already answers, otherwise
starts `src/http/main.ts` itself, waits for it to become reachable, runs the same
monitor in-process, and on exit cleans up only the HTTP process it started (a
reused runtime is never touched). See
[`typescript/docs/operators/development-live-work.md`](typescript/docs/operators/development-live-work.md)
for the underlying read-model contract (mission/issue projection, availability
states, ΩΣ readiness semantics) both surfaces render.

### Reminder due values

Jarvis always preserves the exact `--due` text as `dueRaw`. It also stores `dueAt` and `dueTimezone` when the value can be interpreted conservatively. Supported normalized forms include ISO timestamps with an offset, `YYYY-MM-DD`, Australian `DD/MM/YYYY`, `today 9am`, `tomorrow 9am`, and named weekdays such as `Friday 9am`.

Ambiguous or unrecognised text such as `after Claire calls` is retained without inventing a timestamp. Local wall-clock values use `JARVIS_TIMEZONE` when configured, otherwise the machine's IANA timezone. For Benny's normal deployment this can be made explicit in `.env.local`:

```text
JARVIS_TIMEZONE=Australia/Melbourne
```

Invalid timezone configuration fails the reminder command rather than saving a guessed time. Existing version 1 JSON documents and backup archives remain readable; their old free-form `due` value is migrated in memory to `dueRaw`.

### Local JSON persistence

JSON is the default provider. Assistant state, memory stores, and business records are stored as `typescript/data/jarvis-*.json`. Git ignores those documents and their lock, temporary, reclaim, and `.corrupt-*` sidecars, plus `jarvis-operator-audit.jsonl`. Writes use a temporary file plus atomic rename. Malformed or unsupported files are moved aside with a `.corrupt-*` suffix so the CLI can start with an empty document while preserving the bad file for recovery.

Removing the tracked runtime file does not remove its older copies from Git history. Scrub repository history separately if an earlier state file contained sensitive personal data.

The JSON provider serialises mutations across local processes with an adjacent `.lock` file. Each mutation acquires the lock, re-reads the latest complete document, writes by atomic replacement, and releases the lock. Reads re-read the file so an already-running process sees changes made by another process. A live lock times out with an actionable error, while a lock left by a process that has exited is reclaimed. Convex remains the preferred provider for access from multiple machines.

### Convex persistence and service authentication

Convex is opt-in. This single-user CLI uses a shared service token rather than pretending to be a browser user with an OIDC identity provider. Every public Convex query and mutation checks the token against the deployment environment before accessing the owner-scoped records.

Convex creates `typescript/.env.local` when the project is linked. Add these local-only values to that file:

```text
PERSISTENCE_PROVIDER=convex
JARVIS_SERVICE_TOKEN=<strong random secret>
JARVIS_TIMEZONE=Australia/Melbourne
```

The Convex development deployment must contain the same service secret:

```bash
npx convex env set JARVIS_SERVICE_TOKEN
```

Enter the value interactively so it does not appear in shell history. The CLI loads `.env.local` on startup. `CONVEX_URL` is public routing information and is not treated as authentication.

This service-token model is intentionally single-user. Replace it with a real OIDC user-authentication provider before exposing Jarvis as a multi-user application. The accepted ownership and concurrency decision is documented in [`typescript/docs/architecture/ownership-and-concurrency.md`](typescript/docs/architecture/ownership-and-concurrency.md).

After the deployment secret is configured, run `npx convex dev` to type-check, generate `convex/_generated`, and sync the functions to the development deployment. Do not use `npx convex deploy` until the production deployment is intentionally being configured.

### Service-token rotation

The deployment accepts an optional `JARVIS_SERVICE_TOKEN_PREVIOUS` during a controlled overlap window. This allows the server and local CLI to switch tokens without downtime. The previous token is rejected again as soon as the overlap variable is removed.

First sync the overlap-capable auth code while the existing token is still current:

```bash
cd typescript
npx convex dev --once --tail-logs disable
```

Then rotate without printing either token:

```bash
set -a
. ./.env.local
set +a

OLD_TOKEN="$JARVIS_SERVICE_TOKEN"
NEW_TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"

printf '%s\n' "$OLD_TOKEN" | npx convex env set JARVIS_SERVICE_TOKEN_PREVIOUS
printf '%s\n' "$NEW_TOKEN" | npx convex env set JARVIS_SERVICE_TOKEN

sed -i '/^JARVIS_SERVICE_TOKEN=/d' .env.local
printf 'JARVIS_SERVICE_TOKEN=%s\n' "$NEW_TOKEN" >> .env.local
chmod 600 .env.local

unset JARVIS_SERVICE_TOKEN
npm run smoke:convex && npx convex env remove JARVIS_SERVICE_TOKEN_PREVIOUS

unset OLD_TOKEN NEW_TOKEN
```

If the smoke test fails, keep `JARVIS_SERVICE_TOKEN_PREVIOUS` set until the local token is corrected. Removing it is the revocation step for the old credential. Never paste either token into Git, logs, issues, or chat.

The loopback Settings → Credentials page (`http://127.0.0.1:3000/settings/credentials` while `npm run start:http` is bound to loopback) guides token generation and the stdin `env set` steps. The JSON status and the page show short fingerprint chips. The page does not embed SHA-256 digests and does not offer End overlap. Removal stays on `/settings/danger`. The page does not call `npx convex env set` for you. See [`typescript/docs/operators/credentials-settings.md`](typescript/docs/operators/credentials-settings.md).

Settings → Danger zone (`http://127.0.0.1:3000/settings/danger` on that same loopback bind) is the only End path. Confirmations are `END OVERLAP`, `END APPROVAL OVERLAP`, and `END DELIVERY OVERLAP`. It runs `npx convex env remove` for the matching previous variable and does not delete Convex owner data. Reset local JSON and Clear local quarantine files under `typescript/data/` and leave Convex untouched. Backup is a link to Persistence Backup, not an export on this page. See [`typescript/docs/operators/danger-zone.md`](typescript/docs/operators/danger-zone.md).

### Live Convex smoke test

The smoke command refuses any deployment whose `CONVEX_DEPLOYMENT` does not start with `dev:`. It creates, updates, lists, re-reads through fresh provider instances, completes, removes, and cleans up a uniquely named task and reminder. It verifies task title/category changes and reminder title/due changes before cleanup. Cleanup is attempted after both successful and failed runs, and surfaced errors redact the configured service token.

Run it only after syncing the current functions to the development deployment:

```bash
cd typescript
npx convex dev --once --tail-logs disable
npm run smoke:convex
```

Do not run the smoke command while deliberately testing against production. The deployment guard is there to fail closed.

### Backup, verification, and restore

Backups are provider-neutral JSON archives containing assistant state, tasks, reminders, builds, build logs, upgrades, assets, preferences, source IDs, source timestamps, and normalized reminder due data. Files are created with private permissions and an existing backup file is never overwritten. Version 1 and version 2 archives remain accepted and are migrated to the current version during validation (a migrated legacy archive simply carries no build/build-log/upgrade/asset/preference records).

```bash
cd typescript
BACKUP_FILE="backups/jarvis-$(date +%Y%m%d-%H%M%S).json"
npm run backup -- export "$BACKUP_FILE"
npm run backup -- verify "$BACKUP_FILE"
```

`verify` restores the archive into isolated temporary JSON storage, checks tasks, reminders, completion state, due fields, builds/build logs/upgrades/assets/preferences, and remapped id references, then deletes the temporary files. It does not touch the configured live provider.

Settings → Persistence (operator console) shows the active provider and wraps these commands. It does not switch providers, fall back from Convex to JSON, or treat an archive v4 partial archive as full recovery. See `typescript/docs/operators/persistence-settings.md`.

A real restore is deliberately empty-target only and requires an explicit confirmation flag:

```bash
npm run backup -- restore "$BACKUP_FILE" --confirm-empty-target
```

Restore refuses any provider or memory store that already contains data. It rolls back records created during a failed restore of assistant state, tasks, and reminders (that portion is one atomic operation); builds, build logs, upgrades, assets, and preferences are restored afterward with one `add()` call per record and are not covered by that same rollback — see the `BackupMemoryStores` doc comment in `typescript/src/backup/backup.ts`. Because JSON and Convex issue their own record IDs and timestamps, a portable restore recreates those values; known and nested record-ID references inside assistant state and build logs/upgrades' `buildId` are remapped automatically. The archive retains the original IDs and timestamps for audit purposes.

**Business records and archive v4:** the classic archive above (`export`/`verify`/`restore`) covers assistant state, tasks, reminders, builds, build logs, upgrades, assets and preferences only. It does _not_ include clients, properties, projects, quotes, invoices, enquiries, errands or business settings.

Those business records are covered by archive v4, a separate, additive format:

```bash
npm run backup -- export-v4 <file>
npm run backup -- verify-v4 <file>
npm run backup -- restore-v4 <file> <empty-destination-dir> [--allow-partial] [--resume]
```

Its `businessRecords` group captures clients, properties, projects, quotes, invoices, enquiries, errands and business settings, alongside the `core` and `memory` groups. Ids, timestamps and order are kept verbatim, and cross-record references the source can't resolve are recorded in the manifest, not repaired.

Archive v4 has real limits:

- **JSON only.** It reads the JSON stores directly. With `PERSISTENCE_PROVIDER=convex`, `export-v4` refuses rather than write an archive that omits the data in use.
- **Always partial today.** The `notesAndEvidence`, `orchestration` and `quoteAggregate` groups (including the Convex quote lifecycle) are not covered. Every archive is marked `completeness: partial`, and the full-recovery restore path refuses it. `restore-v4 --allow-partial` restores the covered groups into a new, empty directory; it never merges into live data.

See [`typescript/docs/operators/archive-v4.md`](typescript/docs/operators/archive-v4.md) for the format, restore semantics and the interrupted-restore drill.

### Agent orchestration prototype (standalone, legacy)

```bash
cd typescript
npm run agent:check
npm run agent:repl
```

`src/agent/*` is a self-contained conversation/plan/execute/learn prototype, separate from the maintained task/reminder CLI above and from the live `src/orchestration/*` DAG engine — it shares no code or state with either, and is not wired into the HTTP or MCP adapters. `agent:check` runs one representative scenario ("Start job j1") end to end and prints a structured report plus a governed-autonomy demo, exiting non-zero if any validation fails. `agent:repl` is an interactive session over a single in-memory agent system (state lives only for that session): type an utterance (`start job j1`, `prepare job j1`, `complete job j1`), `snapshot` for learning stats and a memory snapshot, or `help`.

Both commands are real and test-covered, not dead code — but `docs/security/2026-09-12-full-repository-audit.md` (section 3) flags `src/agent/*` as an unresolved naming-collision hazard with the live governed modules (`OrchestrationGraph`, `SafetyEnvelope`/`SafetyResult` exist as two unrelated implementations, one per module) and recommends deciding whether to rename or retire it. That decision hasn't been made yet, so treat this as a standalone experimentation tool, not a supported part of Jarvis's governed pipeline.

## Checks

```bash
cd typescript
npm ci
npm run check
```

`npm run check` runs the TypeScript compiler, ESLint (including the Convex rules), Prettier verification, and the full test suite.

`npm run test:coverage` runs the same tests with Node's built-in coverage report. CI prints this report for every TypeScript pull request and `main` update; coverage output is diagnostic and does not alter runtime behaviour.

Keep it boring first. Boring is what works.
