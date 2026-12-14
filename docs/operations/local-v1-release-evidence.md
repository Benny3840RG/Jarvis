# Jarvis Local V1 release evidence ledger

**Tracker:** #697. **Runbook:** `docs/operations/local-v1-commissioning-runbook.md`.
**Release plan:** `docs/operations/local-v1-release-plan.md`.
**Owner card:** `local-v1-release` in `typescript/src/ownerGate/ownerDecisionManifest.json`.
**Reconciled against:** `main` at `5032d7fd` and the live owner-decision queue (22 Nov 2026).

This ledger maps each item in #697's definition of done to its evidence: where
it is recorded, the commit it was proven on, and what is still missing. It fills
the release card's "release evidence is not recorded" prerequisite. It does not
make the release decision. Designating a candidate **JARVIS LOCAL V1** is the
owner's decision alone (runbook Stage 10).

The ledger only records references: comment ids, PR numbers, commit SHAs and
host file paths. Raw host output, secrets and customer-shaped data stay in the
out-of-repo evidence log described at the top of the runbook.

Evidence proven on an earlier commit is **not** evidence for the release
candidate. Stage 10 re-runs the code gates on the frozen SHA, and the
"Re-prove on the candidate" column lists what has to be repeated or read again.

## Status key

- **Proven:** evidence exists and, where an owner decision applies, it is approved.
- **Ready for decision:** evidence exists and its owner card has no missing
  prerequisites, but the owner has not approved it yet.
- **Partial:** some evidence exists, but on an older commit or for only part of the item.
- **Not started:** no evidence yet.

## Definition of done

| #   | Item (#697)                                            | Status          | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Re-prove on the candidate                                                          |
| --- | ------------------------------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| 1   | One known-good local runtime locked and verified       | Proven          | Candidate `1058a439` locked on the host on 24 Nov: clean checkout, Node 24.21.0, `npm ci` with 0 vulnerabilities. Convex dev `dev:outgoing-ram-798` deployed from `1058a439` by the Development commissioning workflow (run 45288558910, attempt 3, all steps green). The `jarvis.service` release-identity drop-in now pins `JARVIS_SOURCE_VERSION` to `1058a439`, and authenticated status reports `sourceVersion` `1058a439`, `deploymentVersion` `dev:outgoing-ram-798`, provider `convex` reachable and schema-compatible. Earlier proofs: `cd7b613a` (#697 comment 6759238382) and `28d35737` (#697 comment 7027465234).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Done on `1058a439`.                                                                |
| 2   | Maintained checks and OpenAPI lint pass                | Proven (ticked) | Required checks run on every merge to `main`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Yes. Run `npm run check` and OpenAPI lint on the frozen SHA (runbook Stage 1).     |
| 3   | HUD and MCP usable against dev persistence             | Proven          | On `1058a439`, 24 Nov: `/healthz`, `/hud` and `/api/v1/hud/snapshot` returned 200 and the snapshot reports `sourceVersion` `1058a439`. After restarting `jarvis-browser.service`, the real MCP smoke (`npm run smoke:mcp`) passed against `dev:outgoing-ram-798`: tools, widget, status, task and reminder lifecycles, and cleanup. Earlier proof on `cd7b613a` (#697 comment 6759238382).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Done on `1058a439`.                                                                |
| 4   | #567 guarded voice commissioning passes                | Proven          | Spoken run on the Lenovo, 13 Nov (#567 comment 6851388839), and its fix #809. Owner card `voice-host-commissioning` approved and executed. #567 closed as commissioned (#567 comment 7063052190).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Read only. Confirm the candidate contains #809.                                    |
| 5   | Voice read queries return authoritative data           | Proven (ticked) | #704 and later voice PRs, covered by merged tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | No, beyond the item 2 checks.                                                      |
| 6   | Safe voice writes reuse existing paths                 | Proven (ticked) | #714 and later voice PRs, covered by merged tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | No, beyond the item 2 checks.                                                      |
| 7   | #294 and #297 satisfied by one non-customer run        | Proven          | Traced commissioning run on `56280fa9` (#869 comment 7065797361), the ledger history and immutable-id confirmation (#873), and the evidence kit (#867). Card `outlook-evidence-acceptance` (#874) approved and executed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | No, unless the candidate changes the quote send or reconciliation path.            |
| 8   | One complete Beez Treez workflow end to end            | Proven          | `commission:beez-treez-workflow` on merged `b11f1a4f`: all 14 checks, `workflow.proven: true`, with one send to the owner's own mailbox (#869 comment 7066902191). Kit merged in #875 and recorded on the release card in #876.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Optional. Re-run only if the candidate changes the workflow path.                  |
| 9   | Home records and the Google Home announcement path     | Proven          | Live task/reminder/errand persistence and restart readback on `cd7b613a` (#697 comment 6761875450). Card `google-home-announcement` approved and **executed**. On 22 Nov the speaker chosen in #869 comment 7063313389 ("Tayah’s bedside") was pinned. The first two ToolActions, `ghome-commission-20261122-1` (receipt `8284344821107a8da607e73fb6638437`) and `-2` (receipt `07fae9d6a2065771f4a981caef48a37f`), ended `indeterminate` at about 5.3 s (blocker B2, now resolved). After #880 on `bb2bcedf`, `ghome-commission-20261122-3` (project `nolan-voice`) was approved and executed once: receipt `deffc2da9c101979e7b3357869d1e655` `succeeded` in about 9 s, and the owner heard the full announcement. The card records it as `executed`. **Re-proven on `1058a439`, 24 Nov:** a tagged task, reminder and errand (`lv1-reprove-d91ca38d`) were created and updated over HTTP, both services were restarted, and all three read back with their updated values (the HUD snapshot showed the task and reminder); they were then deleted and none remain. `home:kit` on the host: target `Tayah’s bedside` pinned, 2 Cast devices discovered, local TTS audible, 23/23 fail-closed drills passed, `governedAnnouncement` `not-executed`. No new announcement was played. | Done on `1058a439`. A new announcement would need a new action and owner approval. |
| 10  | Workshop records usable as the daily surface           | Partial         | Live workshop build, build-log, upgrade and asset proof with restart readback on `cd7b613a` (#697 comment 6760915728).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Light. Re-read through MCP or the HUD on the candidate during the dogfood pass.    |
| 11  | Dataset recoverable through isolated restore           | Proven          | Recovery PASS on `28d35737`: capture, restore and restart, all six checks (#697 comment 7027465234). Host proof on `ca7f256f` (#865). Card `recovery-isolated-proof` approved and executed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | No, unless the candidate changes the archive or restore code.                      |
| 12  | Restart preserves state; missing hardware fails closed | Proven          | On `1058a439`, 24 Nov: both services restarted and returned `active`, status `ok`, and the item 9 records survived the restart. After the restart, the voice command `workshop lights off` returned `actuation-unavailable` with "Hardware is unavailable; the command failed closed." The Google Home kit's 23 fail-closed drills also passed. Restore and restart on an isolated backend: item 11.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Done on `1058a439`.                                                                |
| 13  | Integrated dogfood pass finds no release blocker       | Not started     | None yet. Use the dogfood log below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | This is a candidate-only step.                                                     |
| 14  | Independent review finds no unresolved blocker         | Not started     | None yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | This is a candidate-only step.                                                     |
| 15  | Release SHA, evidence and operator runbook recorded    | Partial         | The runbook exists. This ledger records the evidence. Candidate `1058a439` is frozen; see the freeze record below. Designation awaits items 13 and 14.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Fill in the remaining freeze-record lines.                                         |

"Ticked" means the box is already checked in the #697 issue body. The other
boxes in the issue body are older than this ledger.

## Blockers found before the freeze

- **B1 (resolved 24 Nov): deploy Convex dev from the candidate.** On 21 Nov,
  the commissioning instance rejected `executionId` on tool-action claim
  because its Convex functions predated `79aa1776` (#866). On 24 Nov the
  Development commissioning workflow deployed `1058a439` to
  `dev:outgoing-ram-798` (run 45288558910). Attempts 1 and 2 deployed
  successfully but failed the reconciliation smoke (see known limitations);
  attempt 3 passed every step.
- **B2 (resolved 22 Nov): the Google Home announcement did not play.** The
  first two 22 Nov attempts reached the Hub (its music stopped) and ended
  `indeterminate` after about 5.3 seconds. Cause: the executor's default
  5 000 ms execution limit. No caller passed `timeoutMs`, and an announcement
  (speech synthesis, connect, launch, load, play) takes longer. #879 records
  the provider's failure code on receipts. #880 gives `home:announce` and
  `device:announce` a 30 000 ms limit. The third action,
  `ghome-commission-20261122-3`, succeeded in about 9 s on `bb2bcedf`, and the
  owner heard it in full. Neither indeterminate action was retried.

## Known limitations to record with the release

- The reconciliation section of `npm run smoke:convex` claims the oldest
  pending record in the shared queue, not only its own synthetic record. On
  24 Nov it claimed the two indeterminate 22 Nov announcements
  (`ghome-commission-20261122-1` and `-2`), which have no Cast adapter in CI,
  and moved them to `escalated` (operator review) before attempt 3 passed.
  Their receipts and the owner card are unchanged. Fixed on `main` after the
  freeze: the smoke now claims only its own record (`claimNext` takes an
  optional `reconciliationId`). The fix is not part of candidate `1058a439`,
  whose smoke still has this behaviour.
- Archive `completeness` stays `partial` by design. Capture and restore are
  proven, but the host restart step is the only part with a single operator
  command (`commission:local-v1-recovery`).
- Totality reasoning uses the Anthropic provider (#870). Card
  `voice-model-provider-key` (`TOTALITY_REASONER_PROVIDER=anthropic`) is
  approved and executed. Voice does not depend on it.
- Physical machinery control is out of scope (V1.1). Remote exposure (#306),
  production operations (#307) and durable orchestration (#324) come after
  Local V1. TypeScript 7 (#561) is blocked upstream.

## Resuming the dogfood pass

Reconciled against `main` at `e106e224` (15 Dec Melbourne time, 14 Dec UTC).
The item-by-item list covers the 60 commits from candidate `1058a439` to `e601f75d` (10 Dec). The later
merges, #956, #957, #967 and #969, are noted where they matter (items 2 and 8
and the review list). This section is a reading of merged code and PRs. It is not
evidence for any item, and none of it has been checked by the owner on the
host.

### The two reasons for the 24 Nov pause

- **"The voice read everything back."** #889 (merged 24 Nov, after the
  freeze) saves personal voice writes at once with a short spoken reply and
  "Nolan undo", instead of a read-back and confirm. Later voice PRs (#897,
  #899, #927, #930) added replies in the same short style.
- **"Most of the browser HUD did nothing."** #890 made the task and reminder
  buttons work on `/hud`. #910 fixed the remaining dead controls it found and
  added `tests/hudBrowserBridge.test.ts`, which fails CI when a HUD control has
  no `/hud` route. #911 and #941 added Delete, Dismiss and Approvals.

Both have merged fixes. Whether they are enough is the owner's call during the
dogfood pass itself.

### Before freezing the next candidate

- **Item 2:** freeze on `main` at or after `e48e2d56` (#957). Before it, the
  npm audit step failed on GHSA-wpxp-gqx6-4p5w (`convex-helpers` below
  0.1.132), so an older candidate fails item 2.
- **Item 1 (blocker B1 again):** `typescript/convex/` changed since
  `1058a439` (#937 caller time, quote, task, tool-action and rate-limit
  functions). Convex dev has to be redeployed from the new candidate, as on
  24 Nov.

### What changed since `1058a439`, by item

- **Item 3 (HUD and MCP):** most of the 60 commits change the HUD. Re-prove.
- **Item 4 (voice commissioning):** voice behaviour changed (#889, #897,
  #899, #926, #927, #930). Stage 10 asks for a voice regression on the
  candidate.
- **Item 7 (Outlook):** #888 scoped the reconciliation smoke's claim to its own
  record, and the quote lifecycle that send and reconciliation write to changed
  (#925, #929, #931, #932). #929 adds a separate "Mark as sent" path for quotes
  sent outside Jarvis. The ledger says to re-prove only if the send or
  reconciliation path changed; whether these count is for the review to decide.
- **Item 8 (golden workflow):** the quote PDF (#954, #955, #956) and quote
  lifecycle changed. The workflow path changed, so the "optional" re-run applies. It sends
  once to the owner's own mailbox, so it needs the owner's approval.
- **Item 9 (home records):** task and reminder code changed (#889, #911, #942).
  The Google Home announcement code did not change, so no new announcement is
  needed.
- **Item 10 (workshop):** no workshop code changed. The dogfood re-read still
  applies.
- **Item 11 (recovery):** the backup verify code changed (#937: the S4, S5 and
  S6 checks take the caller's time). The ledger says to re-run only if archive
  or restore code changed; this is verify code, so the review should decide.
- **Item 12 (restart, fail closed):** re-run on the candidate, as on 24 Nov.

### Where the independent review (item 14) should look

- Loopback same-origin routes: 2 at `1058a439`, 23 on `main`. They now include
  writes: tasks, reminders, errands, clients, quotes, quote sent and outcome
  records, photo quote drafts and `POST /api/v1/hud/speech` (which spends
  ElevenLabs characters).
- #935 requires a Tailscale login for proxied requests. Phone access arrives
  through Tailscale Serve on loopback, so this is what keeps the loopback routes
  owner-only from the phone. Any tailnet login passes unless
  `JARVIS_TAILNET_OWNER_LOGINS` is set; check it is set on the host.
- #882 security halt reconciliation.
- #950 sends job-site photos to Anthropic when
  `JARVIS_PHOTO_QUOTE_PROVIDER=anthropic`.
- #967 (merged 13 Dec) sends the daily brief to Telegram when
  `JARVIS_TELEGRAM_BOT_TOKEN` and `JARVIS_TELEGRAM_OWNER_CHAT_ID` are set.
  #969 (14 Dec) adds read-only answers to the owner's Telegram messages.
- Not a finding: an earlier audit asked whether
  `quoteFinalization.finalizeRevision` checks the service token. Its internal
  `prepareFinalization` step calls `requireOwner` first.

## Dogfood log (item 13)

Record each time Jarvis had to be bypassed during the dogfood pass (runbook
Stage 9). A bypass that keeps recurring is a release blocker until it is
repaired or removed from V1 scope.

| Date | Area (business / home / workshop / voice / HUD) | What was bypassed and why | Blocker? | Resolution |
| ---- | ----------------------------------------------- | ------------------------- | -------- | ---------- |
|      |                                                 |                           |          |            |

## Freeze record (items 14 and 15)

Fill this in once, for the one candidate SHA.

- **Candidate SHA:** `1058a439d9c8511944e3909d0472de0f2a88668c` (main, 22 Nov
  2026 17:46 +11:00), frozen 24 Nov. Later commits to main, including the one
  that records this freeze, are not part of the candidate.
- **Convex dev deployment redeployed from the candidate (B1):** yes,
  `dev:outgoing-ram-798`, Development commissioning run 45288558910, attempt 3
  green (24 Nov).
- **Stage 1 checks and OpenAPI lint run:** on a clean detached checkout of
  the candidate: `npm run check` exit 0 (node 3585 tests, 3581 pass, 0 fail,
  4 skipped); `npm run openapi:lint` valid with zero warnings. The workflow's
  verification gate also passed on the same SHA.
- **Items 1, 3, 9 and 12 re-proven:** yes, on the host, 24 Nov; results are in
  the table above. They are recorded here rather than on #697, because a #697
  comment would make the `local-v1-release` card's subject pin stale.
- **Dogfood pass completed, with no open blocker:** not yet. Started and
  then **paused on 24 Nov** by the owner before any entry was logged: NOLAN
  needs more work first (most of the browser HUD did nothing, and the voice
  read everything back). The host left the candidate the same day (main
  `9729a8e5`, #889). Freeze a new candidate when the owner resumes, and
  re-prove only what changed.
- **Independent review (who, where, verdict):**
- **Owner designation as JARVIS LOCAL V1 (date, card ledger entry):**
