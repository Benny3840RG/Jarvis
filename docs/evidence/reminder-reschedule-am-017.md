# AM-017 Reschedule reminder — Implementation and Commissioning Evidence

## Disposition

`AM-017 Reschedule reminder` is **lifecycle_status active** as of 6 Dec 2026. The owner approved and ran a commissioning smoke on the authorised development deployment. The record of that run is under "Commissioning smoke" below.

- Convex deployment of `reminders:rescheduleControlled`: **performed**, to the authorised development deployment `dev:outgoing-ram-798` by Development commissioning run 47482215462 (5 Dec 2026)
- Commissioning smoke against that deployment: **performed** on 6 Dec 2026 and passed
- Production deployment: **not authorised and not performed**

## What exists

- `typescript/convex/reminders.ts` — `rescheduleControlled`. It is owner- and project-scoped and replaces the reminder's due value as a whole:
  - the raw text is always kept, and a normalized `dueAt` is stored only with its `dueTimezone`
  - it bumps `revision` and `updatedAt`
  - it retains the result in `internalActionResults` under `actionFamilyId: "AM-017"` and the execution idempotency key
  - a replay returns the original result
  - a different fingerprint on the same key is rejected
  - a reminder in another project, or a missing reminder, returns `null`
- `typescript/convex/internalActionValidators.ts` — `AM-017` is added to the internal action family validator.
- `typescript/src/persistence/convexControlledReminders.ts` — the `reschedule` adapter.
- `typescript/src/actions/taskReminderTools.ts`:
  - `reminders:reschedule` (`TOOL-REMINDERS-RESCHEDULE`) with strict arguments `{ reminderId, dueRaw, dueAt?, dueTimezone? }`, where `dueAt` and `dueTimezone` must be supplied together
  - it is registered **only** when `JARVIS_REMINDER_RESCHEDULE_ENABLED` is exactly `"true"` and the reminder store supports rescheduling
- NOLAN voice (`typescript/src/voice/*`):
  - Phrasings such as "Nolan, move the bar oil reminder to Friday at 9 am" resolve to one reminder in the voice project, are read back with the new time, and on confirm stage `reminders:reschedule` for owner approval.
  - Voice never approves or executes.
  - While the flag is unset, a spoken reschedule is refused before any records are read.

## Local verification

- `TEST-AM-017-DOMAIN-001`: `typescript/convex/reminderReschedule.test.ts` (convex-test, the real mutation)
- `TEST-AM-017-TOOL-001`: `typescript/tests/taskReminderAllowlist.test.ts`
- `TEST-AM-017-PERSIST-001`: `typescript/tests/convexControlledReminders.test.ts`
- `TEST-AM-017-VOICE-001`: `typescript/tests/voiceSafeWrite.test.ts`

## Commissioning smoke (6 Dec 2026)

The server ran with `JARVIS_REMINDER_RESCHEDULE_ENABLED=true`.

1. **Setup.** A voice-project reminder, "Smoke test moving", was created by voice. Its due value was "tomorrow at 7 am" (Australia/Melbourne), and it was written at revision 1 under an AM-006 receipt.
2. **Staging.** The owner said "move … to tomorrow at 9 am" and confirmed it. NOLAN staged `reminders:reschedule` on `nolan-voice`. The staged arguments were `dueRaw` "tomorrow at 9 am", `dueAt` 1796508000000 (Sun 6 Dec 2026, 9:00 am AEDT) and `dueTimezone` Australia/Melbourne. The action was `voice-safe-write:v1:54ad40b8…c9f15d`, with `requiredAuthority` T1. Every safety-binding category passed.
3. **Approve and run.** The owner approved the action and ran it from `/settings/approvals` with the owner's tokens. It was approved at 2026-12-06T03:58:41Z.
4. **Replay.** The owner pressed "Approve and run" again on the same action, which re-ran the execution.
5. **Checks after both runs.**
   - The reminder was at `revision` 2, with `dueAt` 1796508000000 and `dueRaw` "tomorrow at 9 am". It had moved exactly once.
   - `internalActionResults` held exactly **one** AM-017 row for the reminder. That row has `source` `tool-action-http-controller`, idempotency key `tool-action-execution:v1:live:096cc4b2…98faec3` and fingerprint `jarvis-action-fingerprint:v1:8e198247…f772ebee`, and its result is at revision 2. The replay returned the original result and did not write a second row or bump the revision.
6. **Cleanup.** `reminders:cleanupControlled` (project `nolan-voice`) deleted the reminder and its action results. A following `reminders:list` showed no "Smoke test moving".

A direct `reminders:remove` call was refused with "Project-scoped reminders must be changed through controlled reminder execution." That refusal confirms the direct-mutation policy still applies to project-scoped reminders.

## Activation path (completed)

1. Deploy the Convex functions to the authorised development deployment. **Done** on 5 Dec 2026.
2. Set `JARVIS_REMINDER_RESCHEDULE_ENABLED=true` for the server. **Done** on 5 Dec 2026.
3. Run a commissioning smoke: reschedule, replay, confirm a single revision bump, and clean up. **Done** on 6 Dec 2026.
4. Record the run here. **Done.**
5. Change AM-017 and `TOOL-REMINDERS-RESCHEDULE` to `active` in a separate governance change. **Done** in this change.
