# Jarvis TypeScript Roadmap

## NOLAN voice reply diagnostics (#1002, 2026-12-27)

- Benny assigned Codex to investigate the yellow reply warning. Claude is the independent reviewer.
- The service logs a fixed cause for `provider-error` under `[VoiceReply]` and includes the HTTP status when available. It omits transcripts, replies, exception text and credentials. The HUD response stays the same.
- Tests cover streaming, rejected requests, invalid tools, empty answers and a broken logging sink. The original iPhone failure remains unexplained because the old journal omitted the cause.
- Next steps are independent review and the owner’s spoken check. If the warning recurs on an approved build, match its time to the service journal.

## Telegram conversation (2026-12-25)

- Owner asked in chat on 2026-12-25 ("give him the same brain on Telegram"). Claude is the builder.
- Completed:
  - Any message that is not a shortcut goes to the voice conversation service on the client profile, with `addressed: "text"`. He answers in writing, with web search, record lookups and memory.
  - A change asked for by text is only staged, on the voice project. The direct writer is never used, and no question is left armed, so no text can confirm or approve anything. Memory (`remember`, `forget`) is the exception.
  - A reply that fails to send is resent, not asked again.
  - Tests: `tests/telegramConversation.test.ts`, and "text messages (Telegram)" in `tests/voiceDirectWrite.test.ts`.
- Decision: this replaces "no AI model reads your messages". The operator doc says what now leaves the machine.

## Telegram decision notices (2026-12-24)

- Owner asked in chat on 2026-12-24 ("start the Telegram approval notifications"). Claude is the builder.
- Completed:
  - The listener watches each proposal it stages (state `proposed`) and, after every poll, reads its state through the existing `GET /api/v1/projects/{projectId}/tool-actions/{actionId}`.
  - When the state becomes approved, rejected, expired or revoked, it sends one message (`formatDecisionNotice`) and stops watching. An approval notice does not claim the change was made: the state records approval, not the run.
  - A failed read or send is retried next round. A missing proposal (404) or an unknown state is dropped quietly. At most 20 are watched, for at most 7 days.
  - Docs: "When you decide" in `docs/operators/telegram-brief.md`.
  - Tests: `tests/telegramApprovalNotice.test.ts`.
- Decisions:
  - The watch list is in memory, not persisted: no new stored state or backup change. After a restart, earlier proposals get no notice. This is documented.
  - No contract change: the GET route already exists and is read-only.
- Next:
  1. Report whether an approved change actually ran (needs an execution read the listener can see).
  2. Per-session MCP grants.

## NOLAN milestone 1, slice 1: a draft quote's labour by voice (#973, 2026-12-15)

- Benny assigned it in issue #973. Claude is the builder; the automated `jarvis-pr-maintenance/review` (Codex) is the reviewer. Draft PR only. Benny's spoken check on the Lenovo is required before merge.
- Completed (text path, scenario steps 3 and 4):
  - `src/voice/voiceQuoteLabour.ts` (pure, no model call):
    - the "on quote 1042 allow eight hours at a hundred an hour" grammar and "make that six" corrections;
    - spoken numbers in words or digits;
    - whole-cent money;
    - the read-back, which says ex GST and "draft, not a final quote".
  - `src/voice/voiceQuoteEdit.ts`:
    - `AuthoritativeVoiceQuoteEditSource` finds one open quote by number (shared matcher with "I sent quote 1042"), client name or job name;
    - `writeQuoteLabour` saves with `updateDraft`, forking a finalized revision first with `createRevisionFromFinalized`, and refuses if the quote changed since the read-back.
  - `VoiceSession` arms the read-back and remembers the last number changed for 10 minutes. Cancel, profile change and reset forget it.
  - Zero or two matches, an unreadable figure or a recogniser disagreement arm nothing and ask one question.
  - `VoiceController` saves a confirmed quote change through `VoiceDirectWriter` (so `Nolan undo` works) and never stages a ToolAction.
  - HUD wording is in `src/mcp/hud/scripts/09-voice-quote-labour.js`.
  - OpenAPI: `VoiceQuoteLabourCapture`, `VoiceWriteCapture.targetRevision`, and `client.quote-labour` in the `VoiceDispatch` rules. Capture is now also allowed on `saved`/`undone`, as the capture description already said.
  - Tests: `tests/voiceQuoteLabour.test.ts`, `tests/voiceQuoteLabourHttp.test.ts` (HTTP typed path, responses validated against the spec, HUD wording).
  - Doc: "Changing a draft quote's labour" in `docs/operators/voice.md`.
- Decisions:
  - Pattern: dictation read-back + spoken confirm, then the direct writer + undo. It is not saved at once (a money figure should be heard first). It is not staged for approval (a draft edit that is never sent, and reversible).
  - A unitless correction changes the number the last sentence was about: the hours, for "allow N hours at R".
  - "What changed" compares with the saved record. A replaced, unconfirmed read-back is named as not saved.
  - Undo after a fork restores the line items; the new draft revision stays.
- Not done or verified:
  - Spoken use on the Lenovo microphone, and the phone.
  - A live Convex quote register. Tests use an in-memory repository built on the same lifecycle functions.
- Spec drift found, not fixed (out of scope): `VoiceWriteCapture` has no `recipient`/`sentAt`/`outcome`, and `VoiceDispatch` does not list `client.mark-quote-sent` or `client.record-quote-outcome`, so those existing responses do not match the spec.
- Next (from #973's out-of-scope list):
  1. Resuming after a restart ("where did we get to").
  2. Resolving "that deck" from context.
  3. The phone view and the spoken brief.

## Telegram changes staged for approval (2026-12-24)

- Owner asked in chat on 2026-12-24: stage on the existing `nolan-voice` project; tasks and reminders. Claude is the builder.
- Completed:
  - Contract first: `POST /api/v1/capture/proposals` (`stageCaptureProposal`), with `CaptureProposalRequest` and `CaptureProposal` schemas.
  - `src/capture/captureProposal.ts`: validates the request, resolves the capture project and its revision server-side, and stages a T1, non-destructive tool action (`tasks:create` or `reminders:create`). It never approves or executes.
  - The action id comes from channel plus message reference, so a redelivered Telegram message returns the existing proposal (`replayed: true`). A reused reference with different content is a 409.
  - A reminder's exact time is fixed at staging in `JARVIS_TIMEZONE`, so a late approval doesn't move it. Replay ignores that resolved instant.
  - `src/http/captureProposalController.ts`: 201, 422 for a bad body, 503 when tool actions or the capture project are missing, and 409 on conflict.
  - Telegram listener: `add task …` and `remind me to … <day> <time>` stage a proposal. The message reference is `telegram:<chat>:<message id>`. Replies say nothing changes until approval. The help text says Telegram never approves.
  - Docs: "Stage a change for approval" in `docs/operators/telegram-brief.md`.
  - Tests: `tests/captureProposal.test.ts` and `tests/telegramPropose.test.ts`.
- Decisions:
  - Approval stays on the Approvals page with the separate approval token. Telegram has no approve path.
  - Due-time reading reuses `parseReminderDue`: strict, so loose words never become a time.
- Not done: the owner's first live staged message, and approval of it on the Lenovo.
- Next:
  1. Per-session MCP grants (a token can only narrow the deployment grant).
  2. Telegram: tell the owner when a staged proposal is approved or executed.

## MCP read-only tool profile (2026-12-24)

- Owner asked in chat on 2026-12-24: full by default, write tools hidden (not listed) in read-only mode. Claude is the builder.
- Completed:
  - Contract first: `x-chatgpt-app.mcpToolProfile` in `openapi/jarvis.openapi.json`.
  - `JARVIS_MCP_PROFILE` (`full` default, or `read-only`), parsed in `src/mcp/config.ts`. Unknown values refuse startup.
  - `readOnlyMcpTools()` in `src/mcp/capabilityGuard.ts`: tools whose every declared operation is a GET, derived from `MCP_TOOL_OPERATIONS`.
  - `resolveMcpCapabilityGrant(capabilities, profile)`: read-only grants the read set; an allowlist entry naming a write tool under read-only throws.
  - `bindCapabilityGuard` no longer registers tools outside the grant, so they are absent from `tools/list`. The call-time refusal stays as a second check.
  - Docs: "Read-only tool profile" in `docs/operators/chatgpt-preview.md`.
  - Tests: `tests/mcpToolProfile.test.ts`; `tests/mcpCapabilityEnforcement.test.ts` updated for hidden tools.
- Behaviour change: with `JARVIS_MCP_CAPABILITIES` set, ungranted tools are now hidden rather than listed and refused.
- No Convex, backup or HTTP route change.
- Next:
  1. Writes from Telegram staged through Approvals (`propose_change`). A message never both proposes and approves.
  2. Per-session MCP grants (a token can only narrow the deployment grant).

## NOLAN Persistent Presence v1, steps 1–4 (2026-12-17)

- Spec and owner decisions: `../docs/NOLAN-Persistent-Presence-v1.md`. Steps 5–7 design: `../docs/plans/nolan-persistent-presence-steps-5-7.md`.
- Completed:
  - `src/reminders/reminderDelivery.ts`: durable delivery record per reminder occurrence with a stable `deliveryId`, a bounded event log, and a pure decision policy (first send, interrupted resend, transport retry with back-off, one acknowledgement retry for important reminders only, unconfirmed, expired, gave up).
  - `src/reminders/reminderDeliveryStore.ts` (JSON, 0600, `.lock` protocol, corrupt-file quarantine) and `src/persistence/convexReminderDeliveries.ts` + `convex/reminderDeliveries.ts` (new `reminderDeliveries` and `reminderDeliveryTracking` tables). Both meet one compare-and-set contract (`tests/support/reminderDeliveryStoreConformance.ts`).
  - `src/reminders/reminderAlertRuntime.ts` now claims, sends and completes through the record. Generic notification text and headers only; optional OK button (`JARVIS_REMINDER_ACK_BASE_URL`) carries the delivery id, never a credential.
  - `POST /api/v1/reminder-deliveries/{deliveryId}/acknowledge` (contract first in `openapi/jarvis.openapi.json`).
  - Reminders gain `priority` (`normal`|`important`) and `deliveryMechanism` (`server`|`apple-reminders`), set at creation only, kept through update, reschedule, restore and backup on JSON and Convex.
  - JSON `addReminder` now honours the Idempotency-Key across restarts, as Convex already did.
  - Classic backup carries delivery records and the tracking start; restore remaps reminder ids, keeps delivery ids and never replays delivered reminders. Archives without these fields still restore.
- Decisions:
  - Delivery records are separate from reminders, so reminder shapes and old backups stay compatible.
  - The 30-minute catch-up window is replaced by a 24-hour stale limit; older or pre-tracking occurrences are recorded as expired, not replayed.
  - The runtime reads only a two-day window of records, so the Convex bounded-read limit is not reached as records accumulate.
- Not verified on real devices: ntfy iPhone support for the OK (`http`) button, Tailscale Serve reachability from the phone, the Shortcut, Apple Reminders (test 8), and all 14-day live tests.
- Next:
  1. Step 5: Outlook calendar check-in (needs `Calendars.Read`, held for Benny).
  2. Step 6: Healthchecks.io heartbeat (needs an account, held for Benny).
  3. Step 7: scheduled, encrypted, off-site, verified backups (needs tool and destination choice).

## Reminder alerts when due (2026-12-12)

- Completed:
  - `src/reminders/reminderAlerts.ts`: pure selection of reminders that have just fallen due, keyed by id and due time, with a 30-minute catch-up window.
  - `src/reminders/reminderAlertRuntime.ts`: a read-only loop in the HTTP service that pushes each due reminder once to an ntfy topic. Off unless `JARVIS_REMINDER_ALERT_NTFY_URL` is set. Owned by the security-halt supervisor like reconciliation.
  - HUD (`src/mcp/hud/script.js`): a reminder that falls due while `/hud` is open is toasted, logged and spoken once through NOLAN's voice.
  - Operator doc: `docs/operators/reminder-alerts.md`.
- Decisions:
  - No new stored field and no HTTP route, so there is no OpenAPI, Convex schema or backup change.
  - Sent-alert memory is in process only; a restart inside the catch-up window can repeat one alert. Accepted over a new state file for the first slice.
  - ntfy over web push: web push needs VAPID keys, a service worker and an installed home-screen app on iOS; ntfy needs one setting and the ntfy app.
- Next:
  1. Persist sent-alert keys if repeats after a restart turn out to matter.
  2. Show reminder-alert health in system status.

## MCP inbound bearer token (#970, 2026-12-14)

- Owner chose "required, with an explicit opt-out" in chat on 2026-12-14. Claude is the builder.
- Completed:
  - Contract first: `x-chatgpt-app.mcpInboundAuthentication` in `openapi/jarvis.openapi.json`.
  - `resolveJarvisMcpConfig` now returns `inboundAuth`. It defaults to bearer and needs `JARVIS_MCP_BEARER_TOKEN`, which must be at least 32 characters, contain no whitespace, and differ from `JARVIS_SERVICE_TOKEN`. `JARVIS_MCP_AUTH=none` opts out, but not together with a token. Errors never echo the value.
  - `src/mcp/httpServer.ts` answers MCP method requests without the right `Authorization: Bearer` with 401 and `WWW-Authenticate: Bearer`, before reading the body or calling Jarvis HTTP. The comparison uses sha256 digests and `timingSafeEqual`. `GET /` and `OPTIONS` stay open.
  - The paddock probe, `smoke:mcp` and the run-jarvis-backend skill driver send the token. The driver also checks that an anonymous call gets 401.
  - Docs: "MCP inbound authentication" in `docs/operators/chatgpt-preview.md`, the README and the skill doc.
  - Tests: `tests/mcpInboundAuth.test.ts`. Hand-built MCP configs in older tests set `inboundAuth: { kind: "none" }`.
- Decisions:
  - A separate token from the service token, so a leaked MCP client config cannot call Jarvis HTTP directly.
  - No change to Jarvis HTTP routes, Convex or backups.
- Breaking for operators: `npm run paddock`, `start:preview` and `start:mcp` now refuse to start until `.env.local` has `JARVIS_MCP_BEARER_TOKEN` (or `JARVIS_MCP_AUTH=none`).
- Unverified: whether ChatGPT Developer Mode can send a fixed bearer header. If it cannot, a tunnel session needs the opt-out.
- Next:
  1. A server-enforced read-only MCP tool profile.
  2. Writes from Telegram staged through Approvals (`propose_change`). A message never both proposes and approves.

## Telegram stranger alerts (2026-12-19)

- Owner chose this in chat on 2026-12-19 (option 1 of 3: alert only, no pairing, no new access).
- Completed:
  - `pollTelegramOnce` sends the owner one alert when an unknown account sends a fresh private text message. The alert has fixed text plus the numeric account id only. The stranger gets no reply.
  - Limits: one alert per account per 24 hours, at most 5 alerts per 24 hours in total. Failed alerts are logged, not retried, and never block owner replies.
  - Tests in `tests/telegramListener.test.ts`; doc in `docs/operators/telegram-brief.md`.
- Decisions:
  - Pairing (letting a second account in) was not built: it widens access to the brief and needs the owner to say who and what they may see.
  - Alert state is in memory only: no persistence, backup or OpenAPI change. A restart can repeat an alert.
- Next: none queued for Telegram; pairing only if the owner asks.

## Telegram replies, slice 2 (#968, 2026-12-14)

- Owner named Claude builder in chat on 2026-12-14.
- Completed:
  - `npm run telegram:listen` (`src/integrations/telegram/telegramListener.ts`) long-polls `getUpdates` and answers `brief`/`today` and `tomorrow`, with a help reply for anything else.
  - Only fresh (10 minutes or newer) private text messages from `JARVIS_TELEGRAM_OWNER_CHAT_ID` are answered. The offset moves past a message only once it is ignored or its reply is sent. A failed reply is retried after backoff, so delivery is at least once. Message text is never logged.
  - Jarvis failures give a generic reply. A 409 conflict is named in the log. Backoff runs from 5 s to 60 s.
  - `telegramClient.ts` now has one `callTelegram` used by `sendMessage` and `getUpdates`. `TelegramSendError` extends `TelegramApiError`, which carries the HTTP status.
  - Doc: "Ask NOLAN by text" in `docs/operators/telegram-brief.md`.
  - Tests: `tests/telegramListener.test.ts`.
- Decisions:
  - A fixed word grammar, no model call: no API spend and no prompt injection from message text.
  - No route, OpenAPI, Convex or backup change: reads go through the existing `GET /api/v1/brief`, `/projects` and `/reminders` with the service token.
  - The offset lives in memory. After a restart, the last unconfirmed batch is re-read and may be answered twice. The 10-minute age rule skips stale messages and ends retries.
- Not done: the owner's systemd setup and first live exchange.
- Next:
  1. MCP hygiene: an inbound bearer token on the MCP listener, then a server-enforced read-only tool profile.
  2. Writes from Telegram staged through Approvals (`propose_change`). A message never both proposes and approves.

## Telegram morning brief, slice 1 (#966, 2026-12-13)

- Decision (owner, 2026-12-13, after a council review): give NOLAN a text channel inside Jarvis before adopting an agent platform. OpenClaw is set aside for now because of its 2026 security record and because the MCP listener has no inbound auth. It can be revisited on separate hardware with read-only MCP once the guards below exist. The Lenovo can stay on all day but is not the final server, so the runner is a one-shot command for cron or systemd.
- Completed:
  - `npm run telegram:brief` (`src/integrations/telegram/`, `src/tools/runTelegramBrief.ts`) reads `GET /api/v1/brief` and sends one plain-text message to the owner's chat.
  - It is off unless `JARVIS_TELEGRAM_BOT_TOKEN` and `JARVIS_TELEGRAM_OWNER_CHAT_ID` are both set.
  - The token is never echoed or logged. Telegram's reply is read under a 64 KiB cap with a 15 s deadline. Messages are kept under 4096 characters.
  - `resolveJarvisApiConfig` is now exported from `src/mcp/config.ts` so one-shot runners share the MCP adapter's loopback API rules.
  - Operator doc: `docs/operators/telegram-brief.md`.
  - Tests: `tests/telegramBrief.test.ts`.
- Decisions:
  - No HTTP route, OpenAPI, Convex or backup change: the runner is a client of the existing brief route.
  - Messages are plain text (no Markdown/HTML parse mode), so titles cannot inject formatting.
  - Only what the brief holds goes out (titles, quote numbers and totals). Whether Australian privacy law applies has not been checked.
- Not done: the owner's bot setup and first live send.
- Next:
  1. Done in #968: inbound read-only replies by long-polling, accepting only the owner's chat id.
  2. MCP hygiene: an inbound bearer token on the MCP listener, then a server-enforced read-only tool profile.
  3. Writes from Telegram staged through Approvals (`propose_change`). A message never both proposes and approves.

## Local V1: what resuming the dogfood pass needs (#697, 2026-12-12)

- Completed: `docs/operations/local-v1-release-evidence.md` gains "Resuming the dogfood pass". It records that both reasons for the 24 Nov pause have merged fixes (#889 voice replies; #890, #910 HUD controls), and lists, item by item, what changed since candidate `1058a439` and has to be re-proven on the next one.
- Decisions: docs only. No evidence is claimed; the owner decides in the dogfood pass whether the fixes are enough.
- Next:
  1. Owner: resume the dogfood pass on a new frozen candidate, with Convex dev redeployed from it.
  2. Independent review (item 14) on that candidate, starting with the areas the ledger names.

## Parked option: native iOS builds with xtool (2026-12-12)

- Not scheduled. The owner flagged [xtool](https://github.com/xtool-org/xtool) on 2026-12-12 as likely to come in handy.
- What it is, per its README and releases page on that date: an MIT-licensed replacement for Xcode that builds SwiftPM packages into iOS apps and signs and installs them from Linux, WSL or macOS. Stable was v1.24.0; 2.0 was in beta with "no stability guarantees".
- Limits that matter here:
  - On Linux/WSL it did not yet support asset catalogs, App Intents (Siri/Shortcuts) or storyboards.
  - Apple ID sign-in has needed breaking re-login fixes several times.
  - The README does not say whether a paid Apple Developer account is required. Unverified.
  - Installing to a device needs the iPhone connected to a real machine, so it can't be done or tested from a cloud session.
- Why it is parked: Jarvis has no Swift code. The phone experience is the web HUD (Home Screen icon, photo quoting, voice). A native app would mean a second codebase.
- Revisit when the web HUD hits a limit only a native app removes, such as reliable background notifications or capture from the Share sheet. Before that, test HEIC photo quoting on a real iPhone (`docs/operators/quote-from-photos.md` says it hasn't been). Re-check xtool's current state before relying on these notes.

## Branded quote PDF (2026-12-07)

- Completed:
  - `src/quotes/quotePdfRenderer.ts` now draws finalized quotes in the owner's invoice style. This is the owner's decision, 2026-12-07: "1 most professional looking / 2 30 days / 3 30% or staged / 4 yours is fine".
  - The layout:
    - black header and footer with orange accents;
    - ex-GST lines;
    - GST, and TOTAL (INC GST) as the headline figure;
    - 30% deposit and balance rows in the totals box (no staged-payment line; owner, 2026-12-07);
    - a numbered "To accept this quote" box;
    - a bank transfer details box beside it, read from Convex environment variables (the repository is public).
    - the terms line.
  - Money columns are right-aligned using Helvetica metrics.
  - Text wraps by width, not by character count.
  - Operator doc: `docs/operators/quote-pdf.md`.
- Bug fixed: notes with a line break made the PDF fail with `quote-pdf-content-invalid`, which failed finalize. Line breaks now separate paragraphs. Other control characters are still rejected.
- Decisions:
  - No new stored field, so there is no OpenAPI, Convex schema or backup change.
  - Payment terms are fixed, not per-quote data.
  - Bank details are deployment settings (`JARVIS_QUOTE_BANK_*`, `JARVIS_QUOTE_PAYID`): all or nothing, and never stored outside the PDF bytes.
  - `rendererVersion` stays `quote-pdf:v1`. It and the digest describe the stored bytes, which are verified by hash and never re-rendered, so old PDFs stay valid.
- Next:
  1. Logo in the header, once the owner's logo is final.
  2. Default `validUntil` to 30 days when a quote is created.
  3. Use the operator time zone for the quote date.

## Contract: no anonymous security; zero OpenAPI warnings enforced (2026-12-07)

Owner decision (option A), from the Jarvis review of #951. All 27 operations
with `x-jarvis-auth` now declare `security: [{ "serviceToken": [] }]` only; the
`{}` anonymous alternative is gone, so generic tools read them as
token-protected. Behaviour is unchanged: the guard enforces the loopback
exception. See `docs/architecture/loopback-route-contract.md`. The 5
long-standing `no-required-schema-properties-undefined` warnings in
`VoiceDispatch` are fixed with empty property entries (no change to what
validates: 512 sample payloads give identical results before and after), and
`openapi:lint` now runs `recommended-strict`, so any warning fails CI.

## New quote form on the HUD (#949, 2026-12-07)

Operations → **New quote** (`src/mcp/hud/scripts/07-create-quote.js`): pick
or add a client, quote number, lines of description / measured quantity /
unit price ex GST, GST 10% toggle, terms, valid-until, notes. Live totals use
the same rounding as `computeQuoteTotals` (parity-tested). The request is
checked against `parseCreateQuoteRevision` in tests. A photo draft's
**START A QUOTE FROM THIS** copies its suggested scope in as lines with
quantity and price blank. `GET`/`POST /api/v1/clients` and `POST
/api/v1/quotes` are now loopback same-origin callable (contract first);
client edits and deletes stay token-only. Also fixed: the photo-draft route
was not loopback-callable, so the HUD's DRAFT SCOPE got 401. Checked in
Chromium at iPhone 13 size against a local Jarvis (no Convex, so the real
save answered 503; the success path was stubbed). Tests:
`tests/hudCreateQuote.test.ts`, `tests/hudCreateQuoteHttp.test.ts`.

Next: Benny's check on the Lenovo with Convex; the accuracy check on past
measured jobs; editing a saved draft from the HUD.

## Quote from photos on the HUD (#949, 2026-12-07)

Operations → **Quote from photos** on the browser HUD
(`src/mcp/hud/scripts/06-quote-from-photos.js`, markup in the template,
styles in `09-today.css`). The phone shrinks up to 4 photos to JPEG (1280 px
long edge, stepping down to fit 240,000 base64 characters each), posts them,
and shows the on-site checklist first (tick boxes, not saved), then
photo-cited findings, scope, client questions and gaps. Model text is
rendered with text nodes only. Checked in Chromium at desktop and iPhone 13
sizes with two 4032×3024 photos (≈390 KB request). Tests:
`tests/hudQuoteFromPhotos.test.ts`.

Next: done in the New quote entry above.

## Quote from photos, API slice (#949, 2026-12-07)

Owner direction: build "quote from photos" for NOLAN, "most straightforward to
use whilst still being extremely accurate". Decision: photos give the **scope**,
and the tape or laser gives the **measurements**. A photo can't give reliable m², so
no quantity or price is ever derived from one. `POST
/api/v1/quotes/photo-drafts` (`src/quotes/photoQuoteDraft.ts`,
`photoQuoteAnalyzer.ts`, `src/http/photoQuoteDraftController.ts`) returns
photo-cited observations and the fixed on-site measurement checklist. It is
read-only: photos are not stored and no quote is created. It stays off until
`JARVIS_PHOTO_QUOTE_PROVIDER=anthropic`. Operator doc:
`docs/operators/quote-from-photos.md`.

Next: HUD photo upload (resize on device, then prefill the create-quote form
with the measured values; needs the Lenovo spoken check); an accuracy check of
the findings on a handful of past jobs Benny has measured; optional photo
retention as quote evidence (#734 storage design first).

## Voice quote follow-up (2026-12-02)

Owner decision (2 Dec): chase a sent quote 7 days after sending, and record
sends made outside Jarvis by hand later (option C of the quote follow-up plan).
`client.quote-follow-up` now answers from the quote lifecycle register and its
delivery receipts (`src/quotes/quoteFollowUp.ts`). It lists open, finalized
quotes whose latest succeeded receipt is at least 7 days old, plus open quotes
expiring within 7 days. The daily rundown adds "N quotes to chase" only when
some are due. Without the register (no Convex quote persistence), follow-up
stays unavailable and never reads the daily-brief quote file. This replaces
the "owner-wide follow-up remains unsupported" notes below. The catalog
wording change is recorded in voice-intent baseline edition 2026-12-02; the
2026-11-10 edition is kept as it was.

Next: the HUD follow-up column and inbox items; hand-marked sends (`source:
external`, needs a Convex schema change).

## Proactive nudges in the CLI summary (2026-11-27)

`summary` now lists what needs attention: overdue reminders, reminders less
than 15 minutes apart, reminders with due text but no exact time, and pending
tasks untouched for 7 days. Read-only: it suggests and never acts. See
`docs/architecture/proactive-nudges.md`.

Decision: thresholds are fixed constants for now, not settings.

Next:

1. Add a `nudges` field to `GET /api/v1/status` or a new endpoint, OpenAPI first.
2. Show nudges on the HUD Today screen (needs Benny's spoken check).
3. Let voice answer "anything I should know about?" from the same function.

Also fixed: `tests/reminderTypedDue.test.ts` "tonight at 7" failed every
evening from 19:00 to midnight Melbourne time, because it used the real clock
and the parser correctly refuses a past "tonight". The test now pins the clock.

## Security halt stops runtime reconciliation (#839, 2026-11-22)

The service halt now cancels governed executions immediately, then stops the
runtime reconciliation host before it can report verified stopped. The halt
supervisor owns initial reconciliation start and restarts it only after the halt
record reads as running. Halt acknowledgements use contract version 2 and cover
service-controlled work: governed tool executions plus every registered
background runtime. A pre-upgrade version 1 acknowledgement is deliberately
unreadable, so it cannot falsely satisfy the broader stop claim.

Focused tests cover immediate execution cancellation during a slow runtime stop,
initial start, restart-on-resume, restart retry and a failed runtime stop
producing no acknowledgement. A leftover acknowledgement is unreadable after
its writer process exits, so failed cleanup during service restart cannot preserve
a stale verified-stop claim. Other processes and unregistered loops remain
outside the claim. No deployment or live halt was performed.

## PR #806 post-merge owner-decision ledger recovery repair (2026-11-13)

- Local V1 captures require an existing explicit ledger source directory and
  use archive contract version `:2` to make their present/absent ledger claim
  mandatory. Older `:1` archives continue to report `not-captured`.
- Ledger sidecars are part of the resumable JSON restore marker and are checked
  byte-for-byte before an explicit retry. Proof checks the explicit ledger
  source, including a later ledger appearing after an `absent` capture.
- Focused tests cover a missing or empty source, restrictive umask, concurrent
  appends, metadata removal, mismatched source/business paths, interrupted pair
  writes, and refusal of changed or symlinked retained files.
- PR #807 review repair requires the absent proof source directory to exist and
  keeps the in-progress marker through the injected isolated database action;
  failed actions retain their evidence and require operator reconciliation without replay.
- The second PR #807 repair reserves manifest, marker, and every JSON document
  filename from sidecar extras before a fresh or resumed restore can write.
- The third PR #807 repair records a durable action-start marker before the
  isolated Convex action. Any outcome after that point requires operator
  reconciliation; a pre-action interruption can still resume. The resume
  fingerprint covers archive, sidecar, blob, ledger, and target inputs.
- The fourth PR #807 repair removes action-start evidence after durable JSON
  completion. A retained marker is historical only after exact completion and
  restored-file verification; interrupted and tampered markers still require
  reconciliation without action replay.

Next: independent exact-head review, isolated backend restart proof on a future
authorised host, and Benny's separate merge and commissioning decisions.

## Security halt on the HUD (#839, 2026-11-21)

The HUD reads `securityHalt` from status. While dispatch is refused:

- the status pill reads HALTED;
- presence is `blocked`, ahead of approvals and reconciliation;
- the backdrop is STOPPED;
- the footer names the stage.

A service without the field shows no halt. It uses existing elements only, with no layout change. It needs the owner's spoken check before merge.

## Security halt in system status (#839, 2026-11-21)

`GET /api/v1/status` now carries `securityHalt`: the halt `state` (`running`, `requested`, `acknowledged`, `verified-stopped` or `unverifiable`), whether dispatch is allowed, the timestamps and the unsettled count. The owner's reason text is never included. While dispatch is refused, the overall status is `degraded`. A reader failure is reported as refused and unverifiable. The status route derives the state with `summarizeSecurityHalt`. The CLI matches acknowledgements to the halt through the same `haltRefFor` binding.

Next:

1. Feed the halt record into the privileged-operation policy context once a broker exists.
2. Extend cancellation to non-tool background loops (reconciliation, reminders), if the owner wants those covered.

## Security halt cancels in-flight work (#839, 2026-11-21)

Every governed tool execution now registers in a process-wide registry. While halted, a supervisor in the HTTP service cancels each registered execution every second. It writes an owner-private acknowledgement bound to the exact halt record. `npm run sec -- halt` waits up to 5 s and reports `requested`, `acknowledged` or `verified stopped`.

- A halt before the effect starts gives a `safety-blocked` refusal.
- A halt after the effect starts gives `indeterminate`, never `succeeded` or `failed`.
- An effect that ignores its abort keeps the state at `acknowledged` until it settles.

The states cover only governed tool executions in the service process. No new receipt codes, so Convex validators are unchanged.

## Security halt dispatch gate (#839, 2026-11-20)

`npm run sec -- halt|status|resume` writes and reads an owner halt record in the data directory. `ToolExecutionService` checks it before preflight and the single-use claim on every non-dry-run execution, and refuses with `safety-blocked`. A missing record means running. An unreadable, symlinked, oversized or unknown record means halted. A refused attempt consumes nothing. The existing error code is reused, so Convex validators are unchanged.

See [security halt](operators/security-halt.md).

## Situation Snapshot MCP read surface (#837 slice 2, 2026-11-20)

- Added one model-visible `get_situation_snapshot` tool over the existing
  service-token HTTP client and `GET /api/v1/situation`; the existing composer
  and strict snapshot schema remain the only source of snapshot semantics.
- The MCP operation registry and OpenAPI `x-mcp-tool` metadata now declare the
  same read-only operation. No HTTP response or route changed.
- Deterministic MCP fixture coverage checks read-only annotations, the GET and
  service-token boundary, unavailable/unknown/stale reasons, title limits and
  absence of private task keys. No live provider or deployment proof was run.
- Next: independent Claude review and exact-head CI, then Benny's merge
  decision. HUD and voice exposure, and commissioned device health, remain
  separate owner-scoped slices.

## Memory Governance V1, first slice (#838, PR #841, 2026-11-19)

- Added `src/memory/memoryGovernance.ts`, a pure library over caller-supplied
  records. It adds no memory store, HTTP route or Convex schema, and its only
  side effect is staging a proposed change set.
- Governed records are strict zod schemas covering purpose, scope, category,
  provenance, consent, sensitivity, status, lineage, pin/hold/dependents and
  an optional expiry.
- Retention defaults are privacy-first and deeply frozen. Overrides can only
  shorten them. Audit retention stays unconfigured until it has a verification
  reference, and is capped at 36,500 days.
- `previewRetention` is a deterministic dry run that executes zero deletions
  and fails closed:
  - review conditions, duplicate IDs and unconfigured audit retention take
    precedence over expiry and sensitive discard;
  - all ordering is by Unicode code point;
  - a SHA-256 digest binds the whole preview, and `buildDeletionReceipt`
    refuses a tampered preview;
  - only resolved policies are accepted.
- Promotion is consent-gated and only proposes. Approval stays with the user
  through the existing change-set flow.
- Review: Grok, then ten automated Codex rounds. Rounds 1–9 found real edge
  cases, each fixed with a test; round 10 passed. The focused suite has 60
  tests.
- Note: `docs/architecture/memory-governance.md`.
- Next: an HTTP/HUD inventory surface; migrating existing memories into
  governed records; live pruning behind an owner-authorised receipt. Each is a
  separate owner-scoped follow-up.

## Review process: automated Codex review covers the HUD (2026-11-18)

- Cause found: the automated Codex reviewer refused any PR touching a file over
  512 KB, and `src/mcp/dashboard-v1.html` is 533 KB, so every voice/HUD PR was
  `blocked` and the owner relayed manual Codex reviews instead.
- Fix: the fetch and segment caps in `.github/automation/` are now 1 MB (GitHub's
  inline-content limit). The existing segmented review splits the file; #809's
  real before/after HUD plans into 6 of 24 segments.
- Protocol (`docs/operations/dual-agent-coordination.md`): a completed automated
  Codex review counts as the peer review when Claude built the change (Codex
  builds still need a Claude review); merge-only pushes that leave the PR diff
  byte-identical, and where main changed nothing nearby or shared, keep the
  review; merge `main` only when needed; owner runs the
  spoken voice checks before merging voice/HUD changes. Revisit at Local V1
  sign-off.
- Next: split `dashboard-v1.html` into HTML/CSS/JS with no behaviour change;
  tally which review layer caught what over the last ~20 PRs before pruning
  workflows.

## Dated dev-only audit allowlist (2026-11-18)

- CI's `typescript/` audit step now runs `npm run audit:ci`
  (`scripts/check-audit.mjs`) instead of `npm audit --audit-level=moderate`.
  Every moderate-or-worse advisory still blocks, except an allowlisted one
  that has no fixed version, appears only in development dependencies (the
  gate also audits `--omit=dev` and blocks if it reaches production) and has
  not passed its `expires` date (at most 30 days after it was added).
- First entry: GHSA-fc5q-39xc-vjpf (picomatch, all versions <=4.0.7) via
  eslint/vite/vitest, owner-approved, expires 2026-12-02. The same id is in
  the console's allowlist as a stopgap until the console is removed.
- Reason: with no published fix, the advisory made both required checks red
  on main and on every PR (e.g. #809).
- 2026-11-18 (later): `npm audit` stopped reporting the advisory (picomatch
  still 4.0.7), so both allowlist entries were removed; the gate stays.
- Next: remove
  `jarvis-console-01` (owner decision 2026-11-18), which needs its required
  check removed from branch protection by the owner.

## Provider mutation contract suite (2026-11-16)

- One case table (`tests/contracts/providerMutationContract.ts`) now runs
  against the production `JSONPersistence`, `ConvexPersistence` and
  `ConvexControlledTaskStore` classes; Convex runs over convex-test.
- Capability-aware: cases needing `controlled` or `serviceAuth` are skipped
  with a reason on JSON rather than assumed equal.
- Result: no new defect. JSON 6 pass / 4 skipped; Convex 10 pass.
- Mutation check: disabling the shared task guard fails the contract on both
  backends (JSON 1 case, Convex 2), so the suite can detect the #830 defect.
- Not covered: controlled reminder store (cancel/reschedule) and controlled
  task create; Convex smoke against a dev deployment not run.
- Note: `docs/architecture/provider-mutation-contract.md`.
- Next: cross-interface audit (CLI, MCP, voice, HUD → approval, execution,
  receipts, persistence), read-only unless it proves a concrete defect.

## Direct-mutation policy parity for project-scoped records (2026-11-16)

- Defect: Convex `tasks.update/complete/remove` and `reminders.update/remove`
  refused project-scoped records (`projectId` set), but the JSON provider's
  `updateTask/completeTask/removeTask/updateReminder/removeReminder` did not.
  JSON can hold such records because `restoreSnapshotIntoEmpty` preserves
  `projectId`. New tests reproduced the divergence before the fix.
- Fix: the rule now lives in one place, `src/persistence/directMutationPolicy.ts`,
  imported by both `convex/tasks.ts`, `convex/reminders.ts` and
  `src/persistence/jsonPersistence.ts`. Error text is unchanged, so the
  existing HTTP 409 `controlled-*-boundary` mapping applies to both providers.
- Contract: OpenAPI now lists the 409 response that the task/reminder
  PATCH, DELETE and complete routes already returned.
- Trade-off: JSON has no controlled task/reminder store, so a project-scoped
  record restored into JSON is now read-only through the direct API. That
  matches Convex's direct API; it is not a new capability loss on Convex.
- Not done: `npm run smoke:convex` (no dev deployment in this session); the
  Convex change only relocates the guard, covered by
  `convex/controlledMutationBoundary.test.ts`.
- Next: (1) confirm whether a restored project-scoped record in JSON mode is a
  reachable operator scenario and whether it needs a controlled JSON store;
  (2) a shared provider contract suite run against JSON and convex-test for
  the remaining direct-mutation invariants (re-complete, missing IDs).

## NOLAN voice conversation draft (#811, 2026-11-14)

- Added an opt-in Anthropic conversational reply for final wake-authorised
  unrecognised voice utterances after the deterministic session decision.
- Grounding uses only the active profile's existing read-only voice queries;
  no model action authority or persistent conversation state was added.
- Added public configuration status, bounded calls/context/output, fixed
  unavailable codes, HUD rendering and operator privacy documentation.
- Next: independent Claude review of the exact draft head, owner-gated merge,
  then separate live microphone and speech commissioning. Model-initiated
  actions remain a separate future change.

## PR #786 voice inference safety repair (2026-11-11)

- Raw wake-prefixed declarative speech now uses the same accepted-prefix
  normalization as the HTTP voice boundary before intent interpretation.
  `Jarvis I'd send the quote` leaves no pending proposal, and a later `confirm`
  cannot dispatch it; the session keeps the actual transcript in history.
  Direct `can you` requests still enter the existing spoken-confirmation path.
- Modal equipment statements (`can`, `could`, `may`, `might`, `would`, `should`)
  now leave no inferred pending action, including when the modal follows the
  equipment noun. Direct imperative and polite `can/could/would you` requests
  still use the existing confirmation path. Interpreter, session, and HTTP
  regressions cover a later `confirm` after withheld speech.
- The follow-up review repair withholds compound speech even when only one
  action ranks, keeps possessive/plural profile targets bound to their named
  profile, and replaces arbitrary one-edit ASR matching with reviewed aliases.
- Subject-led negated alternatives now block the matching guarded proposal;
  `I'd`/`I'll` reports stay declarative. Active crawler context accepts
  `move forward` through the same confirmation path.
- Interpreter, session, and HTTP regressions assert that unsafe speech leaves
  no pending action and a later `confirm` cannot dispatch.
- Inferred final, wake-authorised commands now reject a recogniser control
  alternative before arming confirmation. A later `confirm` has no pending action.
- Explicit crawler, workshop, trailer, or client wording cannot be rebound to
  another active profile. Unqualified lights use the current crawler, workshop,
  or trailer profile, including on/off in crawler context; inferred commands
  still require spoken confirmation before dispatch.
- Retrospective equipment reports and actuator questions do not produce inferred
  commands. Present-perfect contractions such as `we've put the ramp down`
  are reports, so they leave no pending confirmation. Read-only unpaid-invoice
  questions remain available.
- The prior ambiguous-actuator repair (`094ed3cb`) remains in this candidate;
  canonical exact matching, single-use TTL, and absent hardware are unchanged.

Next: obtain exact-head CI and fresh independent Claude review of the repaired
candidate, then Benny's separate merge decision. Host commissioning and real
hardware proof remain open.

## Local V1 golden business workflow, off-host (#697)

`tests/localV1BusinessGoldenFlow.test.ts` carries one enquiry through MCP and
the HTTP API: client and property, enquiry (with a retried log), conversion to
a job, quote draft and edit, owner review and finalise over HTTP, the PDF
read, a delivery receipt, an invoice draft, the daily brief, the HUD snapshot,
and a restart on the same files.

The run found one defect, now fixed. A job converted from an enquiry that has a
property keeps that `propertyId`, but the MCP output schemas for
`convert_enquiry_to_project` and for every tool that returns a project
(`get_project`, `list_projects`, `update_project`, the brief and the dashboard)
did not declare it. The conversion was written and the tool then reported a
schema error; later project reads failed the same way. Both schemas now match
the OpenAPI `Project`.

MCP boundary: `create_project` and `update_project` do not accept `propertyId`.
An earlier candidate of this change added it and was withdrawn in review,
because the HTTP project route confirms the referenced client exists but does
not check that a `propertyId` exists or belongs to that client. Through MCP a
job only gets a property from `convert_enquiry_to_project`, which copies the
enquiry's. The golden flow asserts only that the two model-visible input
schemas omit the field and that a supported `update_project` leaves the stored
`propertyId` unchanged. It does not prove that a call carrying an undeclared
`propertyId` is rejected at the MCP boundary; no such rejection is enforced or
claimed here.

Open, not changed here (already true on main, tracked as #796): `POST`/`PATCH
/api/v1/projects` and the enquiry routes accept any `propertyId` string, and
`update_project` or the HTTP route can move a job to another client while it
keeps its old property. Closing that needs property existence and client
ownership checks at the HTTP write boundary for create, update, client change
and detach, plus a decision on what happens to jobs when a property is deleted
or moved. MCP must not accept `propertyId` before that lands.

Not proven here: the quote lifecycle, delivery ledger and PDF artifact store
are file-backed test doubles over the real domain helpers, and no email is
sent. The receipt is written straight into the ledger double.

Next: #294 and #297 still need the host commissioning run for a real governed
send; the same flow should then be repeated against the development Convex
deployment on the operator host.

## Offline file-permission education (#777)

The existing `security:interpret` ToolAction now accepts `file-mode` alongside
`port-states`; `file-mode-octal` adds three/four-digit numeric interpretation
with an explicitly supplied file/directory kind and canonical four-digit storage.
`umask` explains illustrative file/directory creation masks, including the
requested-mode and default-ACL caveats, without changing any permissions. It explains regular-file/directory owner, group and other bits,
setuid, setgid and sticky semantics without filesystem, shell, network or model
calls. Strict parsing and proposal minimisation keep names, paths and full
listings out of storage. Existing approval, receipt digest/replay and transient
HTTP answers are reused; existing port-state output remains unchanged.

The creation-mode format additionally calculates a supplied application request
against a supplied umask, with explicit object kind and nine-bit inputs. Both
tokens canonicalise before staging. Default ACLs and inherited special bits
remain outside the calculation; existing umask answers remain unchanged.

Next: exact-head CI and independent review, then owner landing and any separately
authorised deployment. Stage 3 diagnostics and recovery commissioning remain
separate work; no live capability activation is claimed here.

## Maintenance sweep (2026-10-21)

Mission #745 repairs the observed Chromium profile-removal race with bounded
native retries and aligns both agent handovers with the current required-check
policy. Exact-head CI, independent review, concrete findings and owner merge/
deployment decisions remain separate. The dated record is
`docs/operations/system-sweep-2026-10-21.md`.

Read-only host inspection found healthy loopback user services on older checkout
`2d34a741`; no deployment or restart was performed. Outlook has a recorded
18 October dev commissioning run, but acceptance gaps remain and #294/#297 stay
open. Advisory reviewer quota, host update planning and Local V1 commissioning
are follow-through items, not reasons to add new authority or duplicate sends.

Next: verify this exact maintenance candidate in CI and obtain independent review;
then Benny decides landing and any separately scoped host/release work.

## Console 02 readable controls (2026-10-13)

PR #724 maintenance keeps its existing HUD presentation and incorporates
current main. The earlier Focus-only branding/rivet fix remains in place.
Now and Next 3 use a content-sized row instead of the 26px clipped strip;
desktop queue cards retain all three tasks and their clear actions. The
development warning precedes decorative rails, and tactical titles have a
scrollable area above their heading. Source-contract regressions and an
isolated Chromium layout check cover the presentation without live writes.
The narrow overview grows with its tactical content. Browser fixtures satisfy
the inbox contract, and the gate rejects partial renders and JavaScript errors.
The right status column scrolls when needed rather than compressing live labels;
the Stability Monitor keeps its content minimum while decorative charts flex.
The new bezel/title treatment is restricted to wide Focus; other views keep the
original opening, and narrow Focus gets side clearance from the opaque border.

Next: verify the exact candidate in CI, review the fresh browser captures,
and obtain independent review and Benny's exact-candidate decision. No
merge, deployment, host commissioning, or new operator authority is implied.

## Codex v1.13 startup compatibility (2026-10-13)

PR #726 aligns the review and build workers with the unmodified upstream v1.13
socket-isolation implementation. A shared read-only SHA-256 verifier replaces
the v1.12 bundle patch. CI binds both workflow pins, the verifier and the Linux
fixture to the same action, exercises the actual startup commands, and checks
worker denial without removing unrelated service access.

Next:

- Verify exact-head CI, including the disposable Linux socket fixture, and obtain independent review before the owner merge decision.
- Keep model-review quota, owner approval and deployment evidence separate from the startup repair.

## Outlook commissioning preflight (2026-10-07)

Host preflight of the commissioning kit on a personal Outlook mailbox. The kit still uses the existing `quotes:send` stage, approval token, and reconciliation worker. Issues #294 and #297 stay open.

- Named mode stages `senderConnection` for `JARVIS_OUTLOOK_COMMISSIONING_CONNECTION`. Legacy mode still omits it.
- The totality project is required before a client or quote is created.
- Phone numbers and names that stay inside the plain allowlist are not compared. Client contacts are not decoded as RFC 2047. After NFKC and format/bidi/zero-width stripping reach a fixed point, `=`, `?`, `(`, `)`, `"`, or a character outside the allowlist refuses the contact. Mailboxes are compared in canonical form: lowercase, `+tag` removed on every domain, and Gmail dots removed with `googlemail.com` mapped to `gmail.com`. An `a-z`/`0-9` skeleton of the folded contact also refuses when it contains the recipient's canonical local part and the contact is not exactly that recipient, before a client or quote write.
- A consumers-authority mailbox uses Graph `/me` only when every non-empty signed-in `mail` and `userPrincipalName` matches. Tenant mailboxes stay on `/users/{mailbox}`.
- An unquoted trailing comment on `CONVEX_DEPLOYMENT` is stripped for both `.env.local` and a systemd environment file.

Next:

- Leave #294 and #297 open until Benny runs the kit on the host.
- Do not add a second send or approval path.

## LV1-05 safe voice writes (2026-10-07)

Safe voice writes stage on the existing `ToolActionService` only. `tasks/create` and `reminders/create` are the executors voice may target (the same definitions the tool-execution allowlist already runs). Voice never calls `approve` or `execute`. A receipt is produced by the existing `ToolExecutionService` after the existing approval gate. Retry uses a stable action id and the existing execution idempotency key.

Consequential proposals (`quotes:send`, `quotes:draft`) stay intent-only, including after spoken confirm. Errand phrases name MCP `create_errand` and write nothing: there is no ToolAction executor, and voice does not call the errand store. A missing wake word, unknown intent, incomplete capture, or uncommissioned tool-action target stages nothing. Punctuation or whitespace immediately after `Jarvis` is the same wake word; a longer word such as `Jarvisx` is not. A reminder title comes only from capture; a missing or blank title is incomplete and stages nothing. The staged action id includes `expectedRevision`, so the same revision retries one proposal and a different revision is a different proposal. `projectId` and `expectedRevision` are required together: a body with only one is an invalid voice request and stages nothing. Both absent still means the target is uncommissioned.

Catalog summaries for `client.quote-follow-up` and `client.reminders` now match LV1-04: quote follow-up names the missing lifecycle delivery ledger, and reminders include dates beyond the 24-hour brief window.

Next:

- Do not add an errand or note executor inside voice. A note still needs a complete `notes/create` payload before it can stage.
- Owner-wide quote-delivery follow-up remains unsupported.
- Host commissioning (#567) still needs J-arvis online.

## Local V1 home, workshop, and Google Home kit (2026-10-07)

Off-host LV1-07/08 evidence for #697, base `e438f84ca2560a8585139ee09843a822a5f35c15`. No host commissioning is claimed.

- Home tasks, reminders, and errands, plus workshop builds, logs, upgrades, and assets, round-trip through the existing MCP tools and HTTP API. JSON files survive a new app instance (`tests/localV1HomeWorkshopFlow.test.ts`). Errands stay on `jarvis-errands.json` even when `PERSISTENCE_PROVIDER=convex`. The map is `docs/operations/local-v1-home-workshop.md`.
- Open tasks, due reminders, open errands, and derived asset maintenance project into the daily brief and the loopback HUD snapshot. Active builds do not.
- There is no crawler parts list. `upgrade.parts` records parts used in one change. Reminder completion is deletion, not a completed flag.
- Google Home stays on pinned `home:announce`. `npm run home:kit` writes one evidence package with `commissioningClaimed: false`. It does not approve, does not execute a ToolAction, and does not add a Cast path.

Next: voice track calls the tools named in that map; Benny runs the kit on J-arvis after pinning speakers; Convex restart of tasks and workshop records still needs the host.

## LV1-06 operator PDF read and one quote register (2026-10-07)

`GET /api/v1/quotes/{quoteId}/revisions/{revision}/pdf` returns the stored artifact from the existing `quotePdfArtifacts` reader. The reader still checks the revision fingerprint and sha256 digest before any bytes leave the process. No second blob store.

When the quote lifecycle repository is configured, the daily brief and the HUD snapshot both read `listQuotes` plus `getQuote` through `readLifecycleQuoteRegister`. An open finalized revision is `sent` only when the existing delivery ledger has a succeeded receipt for that revision. A finalized quote with no succeeded receipt stays `draft` and is not awaiting a response. The flat quote file is used only when that repository is absent. JSON mode is unchanged.

Voice query briefs still take the flat quote store passed into `createAuthoritativeVoiceQueries`. That path was left alone.

Business jobs still cannot stage `quotes:finalize` or `quotes:send`. See `docs/operations/lv1-06-business-project-tool-actions.md`. Closing that gap would create a totality project, which is a new authority path, so it was not built.

Next:

- Leave #294 and #297 open until the host commissioning kit runs against a mailbox on `JARVIS_OUTLOOK_COMMISSIONING_RECIPIENT_ALLOWLIST`.
- Do not auto-create totality projects from business jobs.
- Voice brief quotes remain on the flat store until a later slice reuses this register without a new authority.

## Local V1 recovery (LV1-09)

Tracker #697. PR 1 locks the live persistence split. PR 2 adds
`captureLocalV1Archive`: one partial archive of business JSON, the classic
Convex snapshot, the existing S6 quote inventory, idempotency receipts, and
PDF bytes. PR 3 adds `restoreLocalV1Archive`, which restores that capture into
a new JSON directory and an injected empty database, then rereads through the
existing stores. `completeness` stays `partial`. Neither function is wired to
`export-v4`. The draft-only S6 helper is unchanged. PR 4 adds
`proveLocalV1Recovery`, which calls that restore and succeeds only when
`liveDirectory` is the restore live data directory, the captured V1
collections are present, PDF blob digests match, the JSON completion marker
and manifest stay `partial`, `assertRecoverable` still throws, and two
injected reads return the same non-empty ids. A restarted `src/http/main.ts`
matches client, task, and build GETs from scratch JSON. Quote GET across a
real restarted process is PROVEN on host at main `2d34a741` with an isolated
self-hosted convex-local-backend on `127.0.0.1` (evidence: host
`~/lv1-01/restart-proof.md`, quote body sha256 `c7fd9977…dbb8`). That run
needed workarounds. A host re-proof of `990bd8c2` passed capture, restore,
field fidelity, and tombstoned replay refusal; the restart step failed because
the isolated child was not given `JARVIS_DELIVERY_RUNTIME_TOKEN`. The follow-up
passes that token, refuses `.convex.cloud` and `.convex.site` (including a
trailing dot or `%2e`), and treats the configured URL as the same host and
port regardless of scheme, localhost aliases, or IPv4-mapped loopback. It
tombstones a deleted task or reminder idempotency key in the same process,
maps a persistence "no longer available" refusal to a non-retryable 409,
projects HUD and brief tasks and reminders through the public HTTP shape, and
restores a direct-create receipt only when it matches an entity key and
fingerprint or a tombstone. Quote and receipt rows are stored under
`jarvis-cli`. The host repeated the full run at `ca7f256f` on 21 Nov 2026,
and it passed on synthetic data (evidence, not acceptance). `npm run commission:local-v1-recovery`
(`runLocalV1RestartProof`) drives that restart step from environment config
against the isolated loopback backend and writes a dated evidence file with the
quote body sha256; it automates only the restart proof and lists capture,
restore, reread, and the rollback assertions as unchecked operator steps. The
driver clears no gate — evidence, not acceptance. The recovery repair makes
configured-target refusal failures reject the proof, records an absent optional
URL as N/A, resolves the environment-loaded live directory and refuses evidence
inside protected data trees or overwriting existing files. Regression evidence
and remaining exact-candidate CI/host gates are tracked in PR #765. `completeness`
stays `partial`. `clear-local` checksums cover the core, memory, and
business files that action quarantines. Full v4 recovery stays refused.
Operator docs name `proveLocalV1Recovery` as that gate and state that classic
restore still writes the live provider. Checkout-local business files stay
under `typescript/data/` unless `JARVIS_DATA_DIR` is set for that process.
Recovery is not complete.

## LV1-04 authoritative voice query bridge (2026-10-07)

Deterministic voice query intents now answer from the same list/brief read models
the HTTP API and daily brief already use. Empty healthy registers are reported as
none or zero. A missing provider or a failed source stays `query-unavailable` and
names that source. Live equipment status stays unavailable; crawler and trailer
queries report recorded build status only.

Next:

- LV1-05 safe voice writes through existing API/MCP/ToolAction paths.
- Owner-wide quote-delivery follow-up remains unsupported (same gap as the
  operations inbox). Voice quote follow-up therefore fails closed as unavailable,
  naming the missing owner-wide governed sent-quote read (lifecycle delivery ledger).
- The daily-brief quote file is not treated as the governed sent-quote register.

## LV1-01 runtime data gitignore (2026-10-07)

Business and memory JSON documents under `typescript/data/` were untracked but not ignored, so a local run could leave private customer records as `?? data/`. `.gitignore` now covers `jarvis-*.json*` and the dot-prefixed atomic temps. `check-repository-hygiene.mjs` asserts those paths are ignored and that tracked fixtures stay tracked. No `.bak` or `-wal` writer exists.

Next: finish the rest of the LV1-01 baseline (local preview, HUD/MCP, entity smoke) on the operator host; then voice commissioning (#567) and the shared Outlook send/reconcile (#294, #297).

## Guarded voice lifecycle review repairs (2026-10-05)

Bounded repairs for #567 / PR #696 (successor to #687), prepared on an isolated
branch so an active writer's candidate is not overwritten:

- Any newly recognised command disarms the previous pending confirmation, so a
  routine stop cannot leave an earlier equipment start armed.
- Browser interruption, profile changes and session expiry invalidate stale work;
  only current, acknowledged session/profile responses can update the HUD.
- Query commands explicitly report `query-unavailable` while no read-only query
  provider is connected. Command recognition is not a successful query answer.
- Regression tests cover the safety transitions and truthful unavailable result.

Remaining gates: run maintained verification on the final patch, obtain fresh
independent exact-head review, resolve active branch ownership, and get the
owner's exact-candidate merge decision. Hardware/query integrations and actual
browser/host commissioning remain separate; no deployment is authorised.

## Guarded voice interface — deterministic core (2026-10-03)

Mission #567 (builder reassigned Codex → Claude by explicit owner instruction; draft PR only).
First slice: the pure, deterministic safety core of the voice interface under `src/voice/`.
No HTTP, browser, or hardware wiring yet — those are the following slices.

Completed:

- `voiceCommands.ts`: the bounded catalog — four profiles (crawler, workshop, trailer, client),
  29 whole-utterance commands classified `query` | `propose` | `actuate` with `routine` |
  `critical` criticality. Globally-unique normalized phrases (so an utterance maps to at most
  one command); every critical command requires a spoken confirmation; actuate commands name a
  hardware target and never a governed tool; propose commands name a governed tool/operation and
  never actuate. `normalizeUtterance` + profile-scoped `findVoiceCommand`.
- `voiceParser.ts`: strict parsing. **Final-only dispatch** — an interim transcript never
  resolves to a command. **Whole-utterance exact match** after normalization — never a
  substring, so a long sentence can't smuggle a command through. Recogniser alternatives only
  reduce confidence: a conflicting alternative → `ambiguous` (fail closed); a lower-confidence
  alternative is never promoted when the top hypothesis doesn't match.
- `voiceHardware.ts`: the actuation boundary. `AbsentHardwareProvider` (the only provider in
  main) reports every target unavailable and never returns a simulated acknowledgement. Only a
  real commissioned adapter may ever return `actuated`.
- `voiceSession.ts`: per-session state. Bounded history ring buffer; single-use, TTL-bound
  pending confirmation (replay-protected by consumption); confirmation invalidated on reset,
  profile change and manual override; actuation fails closed when hardware is unavailable. The
  session only _proposes_ governed actions — it never approves or executes, and spoken
  confirmation never carries an approval token.

Safety contract honored: final-only whole-utterance dispatch, session isolation, governed
confirmations that don't bypass the approval boundary, absent hardware failing closed.

Verification: 42 new unit tests across `tests/voiceCommands|voiceParser|voiceSession.test.ts`;
full `npm run check` green.

### HTTP integration slice (2026-10-03)

Authenticated voice endpoints, contract-first. Every route sits behind the existing global
service-token guard (authentication preserved).

Completed:

- OpenAPI contract first: `GET /api/v1/voice/catalog`, `POST /api/v1/voice/sessions`,
  `POST /api/v1/voice/sessions/{sessionId}/utterances`, `POST .../profile`,
  `DELETE .../{sessionId}`. All marked `x-mcp-tool.exposed: false` (voice is HTTP-only, never an
  MCP tool). `npm run openapi:lint` clean; the route-alignment and capability-metadata contract
  tests cover the new routes.
- `voiceSessionRegistry.ts`: server-authoritative, in-memory, idle-TTL-evicted and
  count-bounded registry of live `VoiceSession`s. The server owns the confirmation lifecycle so a
  client cannot forge or replay a confirmation.
- `voiceController.ts` + `voiceRequest.ts`: stateless controller; strict request validation
  (bounded transcript/alternative sizes) → 422; unknown/expired session → 404.
- Governed boundary preserved exactly: a `propose` dispatch returns the governed tool/operation
  _intent_ only. It never stages, approves or executes a ToolAction — staging and approval stay
  on `/api/v1/projects/{projectId}/tool-actions`, which alone holds the owner approval token. A
  spoken confirm gates a propose/actuate but carries no approval token. (A bare spoken phrase has
  no projectId/revision/arguments, so auto-staging from voice would have to invent a mapping;
  this slice deliberately does not.)

Verification: 15 new tests (`tests/voiceSessionRegistry.test.ts`, `tests/voiceHttp.test.ts`)
covering auth-required, catalog, the full HTTP speech lifecycle (arm → confirm/expire/switch),
fail-closed actuation, 404/422; full `npm run check` green (2354 node tests).

### Browser voice / HUD slice (2026-10-03)

A voice console in the operator HUD (`src/mcp/dashboard-v1.html`): a new "Voice" rail view with
profile selection, an explicit "Enable microphone" button (no auto-listen), wake-word gating
("Jarvis …", including confirm/cancel), streaming recognition with alternatives preserved for
server-side ambiguity checks, TTS read-back, a Stop/interrupt control, a typed fallback,
a live transcript, and authoritative result + pending/unavailable lines.

Auth decision (owner-chosen): the voice routes are **loopback-public like the HUD snapshot**.
A `@LocalLoopbackRoute()` decorator + a `ServiceTokenGuard` bypass allow tokenless access **only**
on a local-serve bind (`serveLocalPage`); on a production bind the service token is still
required (authentication preserved). The credentials dependency on the guard is optional and
fail-closed — a module that does not provide it never grants the bypass. Safe because a voice
`propose` only returns intent; nothing mutating happens even on the loopback-public surface.

Testability: the safety-bearing client logic lives as pure inline functions
(`normalizeVoicePhrase`, `voiceCapabilities`, `voiceWakeGate`, `describeVoiceDispatch`) extracted
and unit-tested in `tests/voiceHudConsole.test.ts`, which also parse-checks the whole inline
dashboard script. The DOM/Web-Speech wiring is thin glue.

Verification: full `npm run check` green (2366 node tests). The HUD's visual layout needs an
owner-side `npm run start:preview` eyeball — it cannot be verified headlessly here.

### Latency telemetry + commissioning slice (2026-10-05)

Completed:

- The voice HUD now reports the measured browser dispatch-to-response round-trip for each final
  typed or speech dispatch. The timer starts when dispatch begins and stops after response JSON
  is parsed; a first dispatch may include session creation. No threshold, recognition-accuracy
  claim, network-wide timing or hardware timing is invented.
- `docs/operators/voice.md` records the commissioning sequence and stop conditions: typed
  fallback, wake-word/final-only behaviour, confirmation/cancel/profile invalidation, auth
  boundary, absent-hardware fail-closed behaviour, and how to record real latency evidence.
- Review repairs preserve the actual recognised alias in session history, treat expired sessions
  as not-live when ending them, and inventory all five HTTP-only voice operations in
  `x-chatgpt-app.restOnlyOperationIds`, each with regression coverage.

Remaining before merge: maintained CI/review on the exact final candidate SHA and the documented
owner-side preview/commissioning evidence. Physical hardware commissioning remains a separate
future adapter gate.

## MCP SDK 2.x migration: ext-apps 2.0 + split core/client/server (2026-10-02)

Mission #562. Adopted `@modelcontextprotocol/ext-apps` 2.0, which replaces the monolithic
`@modelcontextprotocol/sdk` 1.x with the split `@modelcontextprotocol/core` + `/client` +
`/server` 2.x packages. No observable change to the operator/MCP contract — the tool and
resource surface, OpenAPI and dashboard are unchanged.

Completed:

- Dependency swap: removed `@modelcontextprotocol/sdk`; added `core`/`client`/`server` ^2 and
  bumped `ext-apps` to ^2.0.0. Zod was already v4 (ext-apps 2.0's peer), so no schema churn.
- `sdkAdapter.ts` (the single SDK boundary) now re-exports `McpServer` + `createMcpHandler`
  from `@modelcontextprotocol/server`. The removed `StreamableHTTPServerTransport` is replaced
  by `createMcpHandler`'s fetch-shaped handler.
- `httpServer.ts`: rewired from the Node `http`-based `StreamableHTTPServerTransport` to a
  `createMcpHandler` fetch handler, with a small Node↔web-standard bridge (IncomingMessage →
  `Request`, `Response` → ServerResponse) that preserves CORS/origin/cache handling, telemetry,
  and client-disconnect cancellation via the request `AbortSignal`. The buffered body read is
  bounded (1 MiB cap → `413`, replacing the pre-2.x transport's implicit limit) and aborts on
  disconnect.
- Client tools and tests moved off the old `@modelcontextprotocol/sdk/*` sub-paths to
  `@modelcontextprotocol/client` (+ `/validators/ajv`). `registerAppTool` handler typing needed
  no `any`: the existing raw-shape schemas still infer under the 2.x overloads.
- The `sdkAdapter` boundary test now guards `@modelcontextprotocol/server`.

Decisions:

- Kept the stateless per-request serving model (`createMcpHandler`'s default), matching the
  pre-2.x per-request transport — one fresh server instance per request, no shared session.
- The server plane still touches the SDK only through `sdkAdapter.ts`; `ext-apps` remains a
  separate acquired package used directly by the tool-registration modules.

Verification: full `npm run check` green, including the live-HTTP protocol, cancellation and
boundary tests exercising the new transport end to end.

Follow-up (owner): if a Dependabot `@dependabot ignore` was set on #559 for ext-apps 2.x (it is
not in `dependabot.yml`), clear it with `@dependabot unignore @modelcontextprotocol/ext-apps` on
a Dependabot PR so routine updates resume.

## Dashboard: booked jobs in the operations nav badge (2026-10-02)

The operations nav badge now counts booked jobs that need attention, deduped against active
projects so nothing is double-counted. Its project contribution is the number of distinct
project ids across active ∪ overdue ∪ today (a job that is both active and booked counts once;
a non-active booked job — quoted/lead/on_hold that is overdue or due today — adds one). Quotes,
maintenance, enquiries, invoices and errands are unchanged. Dashboard render-only; no contract,
store or test-data change beyond the widget. Covered by a widget test asserting the dedup.

## Daily brief + dashboard: overdue booked jobs (2026-10-02)

Follow-up to the scheduled-jobs slice (#680/#682): the brief and dashboard now also surface
jobs that were booked for a past day and are still not done — "booked but not done".

Completed:

- `composeDailyBrief`'s `scheduled` section gains `overdue` (count + capped list): non-done
  jobs whose `scheduledFor` is before the operator-local today, most overdue (earliest booked
  day) first. Reuses the same `bookedLiveJobs` set and lexicographic `YYYY-MM-DD` comparison as
  today/thisWeek, so it is timezone/DST-correct and guesses no dates.
- OpenAPI first: the `DailyBrief.scheduled` object gains required `overdueCount` + `overdue`;
  the MCP `get_daily_brief` output schema carries them (optional there for older APIs).
- Dashboard: the "Scheduled jobs" panel now leads with OVERDUE rows and its badge reads
  `N OVERDUE · N TODAY · N THIS WEEK`.
- Tests: brief overdue bucketing + ordering + done-exclusion + today-boundary; the widget
  panel renders overdue-first; the live HTTP brief still Ajv-validates against `BriefResponse`.

Decisions:

- Overdue uses the same non-done rule as the other booked buckets (lead/quoted/active/on_hold
  with a past date); a job only leaves overdue when it is marked done or rebooked. Status is not
  changed automatically — the brief only reports.

Next: the nav-badge fold-in (active∩scheduled dedup) shipped — see the booked-jobs nav badge
entry above.

## Console 02 polish (2026-10-08)

The focus header sits on the top bezel: brand at the left, title in the
centre, section nav under the title, status chips at the right. NOW and Next 3
are a short pair above the analyzer, clear of the left column and the tactical
sketch. Instrument plates show one `UNKNOWN` or `NO SIGNAL` tag. The longer
notes (ornament traces, parked needles, uninvented names) stay on the element
title and in this file's operator HUD contract. The bezel is darker gunmetal
with a brass lip and a heavier glass vignette. Core bloom is tighter, with
faint leaders toward the side columns. The tactical node sketch is drawn over
the lower-right coast. Dev Status and Hextrick Nams keep dim icon-and-rail
rows until a real reading arrives.

A later layout pass moved the tactical title to the lower-right of the stage,
beside a scattered node network. The core is 420px so NOW and Next 3 sit clear
of the ring. Status chips wrap inside the top bezel. The Core Analyzer shows
the LIMITS reading once.

## Console 02 fidelity, second pass (2026-10-08)

The focus frame is one viewport-filling bezel: thick weathered steel and brass,
rivets, and a CRT vignette. The coast stays a muted dusk under smoked teal
glass. Plates use thin outlines and small-caps titles. Empty meters keep dim
rails, grids, and ghost traces. The core is the large centre instrument. The
tactical sketch sits on the coast. The cream gauges overlap the bottom bezel.
THE BEEZ TREEZ is printed once on the plaque. Readings are still real fields
or UNKNOWN / no-signal.

## Console 02 fidelity (2026-10-08)

Presentation-only pass on `src/mcp/dashboard-v1.html` toward the Console 02
reference picture. The focus frame has a heavier brass bezel, a brighter dusk
coast, denser instrument chrome, a larger glowing core, thicker tactical
strokes, brass analyzer faders with engraved labels, and gauge captions above
the dial faces. The nav sits on its own row under the title. Every number is
still a real HUD field or `UNKNOWN` / no-signal copy. Ornament waveforms are
labelled as ornament. Screenshots: `docs/screenshots/console-02-1920x1080.png`
and `docs/screenshots/console-02-vs-reference.png`.

Still unlike the reference, on purpose: no copied percents, device totals,
version strings, facility names, or fictional fader names. NOW, Next 3, the
section nav, and the status chips stay because they are operator controls.
The bee-and-tree mark is the existing SVG. Capture, reminders, and the voice
safe-write reason stay on their existing views.

## Console 02 HUD (2026-10-02)

The same operator widget is now the JARVIS TOTALITY Console 02 frame: a
dark weathered bronze bezel with shaded rivets, a photographic dusk coast under
smoked glass, a large bee-and-tree medallion inside a layered amber gauge, and
cream-dial load gauges flanking a vertical Core Analyzer. Display labels use an
inlined Rajdhani subset (no font CDN; loopback CSP allows `font-src data:`).
Gauges without a Jarvis meter stay UNKNOWN with the
needle parked. Instrument chrome (grids, low-opacity tick tracks, parked
needles, an unlabelled tactical map) is drawn even when the reading is UNKNOWN. `GET /hud` and `GET /api/v1/hud/snapshot`
are loopback-only and read-only. Screenshots: `docs/screenshots/`.

## Team Board HUD (2026-10-01)

The operator widget is the 55-inch Team Board: riveted Totality frame, frosted
cards, one NOW action, the Next 3, and a canvas instrument behind the glass.
Motion follows real severity (STOPPED / WARN / OK / UNKNOWN), pauses in a
hidden tab, and holds still under reduced motion. Unread crew, load, next, and
approvals stay UNKNOWN. No sample roster and no new write path.

- Presence and the approval-lifecycle display map are ported from the Codex HUD
  snapshot (`src/hud/`). The widget does not approve, reject, or execute.
- Claude's older `dashboard-v1.html` had nothing main lacks, so it was not copied.
- Contributor notes: `docs/operators/hud.md`.

Next: a proposal list on the dashboard snapshot so Approvals can show stages
without a per-project fan-out; overdue-unstarted jobs on the board.

## Daily brief + dashboard: scheduled jobs (2026-10-01)

Nolan can now answer "what's booked today, what's on this week, and what still needs a date"
— surfacing the `scheduledFor` primitive from the projects-scheduling slice (#679). Mission #680.

Completed:

- `composeDailyBrief` gains a `scheduled` section: `today` (jobs booked for the operator-local
  today), `thisWeek` (booked later in the current Mon–Sun week, after today through Sunday), and
  `unscheduled` (active-status jobs with no booked date), each with a count and a capped list.
  Done jobs are excluded from today/thisWeek.
- Deterministic, timezone-correct dates: the local "today" is derived from the brief's `now` +
  IANA `timezone` via `Intl` (exported `operatorLocalDate`), and the week from the calendar date
  itself (exported `isoWeekRange`). All date comparisons are lexicographic on `YYYY-MM-DD`. No
  dates are guessed.
- OpenAPI first: `DailyBrief` gains a required `scheduled` object; the MCP `get_daily_brief`
  output schema carries it (optional there, so the adapter still accepts an older API's brief).
- Dashboard: a "Booked today" stat and a "Scheduled jobs" panel (TODAY / THIS WEEK rows) in the
  operations view, null-guarded like the other optional sections.
- Tests: `brief.test.ts` (bucketing, timezone-vs-UTC day, DST offset, Mon–Sun week incl. a
  year boundary, Sunday empty-week, cap/empty), `briefHttp.test.ts` (live `scheduled`, still
  Ajv-validated against the OpenAPI `BriefResponse`), and the widget scheduled-panel render.

Decisions:

- "This week" is the current Monday–Sunday calendar week (AU/ISO convention), not a rolling
  7-day window, so the boundary is well-defined and testable; today sits in its own bucket and
  `thisWeek` is strictly the days after today through Sunday.
- The headline sentence is left unchanged (its ordered items are contract-anchored in tests);
  scheduling is surfaced as its own section and dashboard panel instead.
- Past-dated still-active jobs ("booked but not done") are out of scope for this slice; an
  overdue-unstarted view can build on the same field next.

Next: an overdue-unstarted ("was booked, still open") view; optionally a headline mention.

## Projects: scheduled date (job booking) (2026-10-01)

Jobs (projects) can now carry the day they're booked for — the foundation for a scheduling
view. Settable and clearable from chat; nothing is surfaced in the brief yet (that follows).

Completed:

- `Project` gains an optional `scheduledFor` ISO `YYYY-MM-DD` date, threaded through the
  JSON and in-memory stores (set on add, set/reschedule/clear-with-null on update), the HTTP
  create/update validators (strict ISO + real-calendar-date validation), and the
  `create_project`/`update_project` MCP tools.
- OpenAPI first: `Project`, `CreateProjectRequest` and `UpdateProjectRequest` gain
  `scheduledFor` (date-format, `YYYY-MM-DD` pattern; nullable on update).
- Backup: the v4 business source carries `scheduledFor` (added to `PROJECT_KEYS` and
  `parseProject` as an optional field, so **older archives without it still restore**).
- Tests: store set/reschedule/clear and durability; HTTP validator accepts valid ISO and
  rejects bad shapes and impossible calendar dates; the backup round-trip fixture carries it.

Decisions:

- Projects are JSON/in-memory only (no Convex project store), so there was no Convex layer to
  change. The field is optional and additive — no migration, old backups remain readable.
- ISO `YYYY-MM-DD` (date-only), not free text: it is forward-compatible with a future
  datetime and lets a later brief/dashboard view sort and window "what's booked this week".

Next: surface scheduled jobs in the daily brief and dashboard (this week / overdue-unstarted).

## Dashboard: errands panel in the operations view (2026-10-01)

The errands the brief now carries also show on the operator console, so the home sector
is visible where Benny already watches business operations (the #674 pattern).

- `src/mcp/dashboard-v1.html`: an "Errands to run" snapshot tile (`brief-errand-count`) and a
  list panel (`operations-errand-list` / `operations-errand-count`), each open errand showing
  its place (or "NO SET PLACE"). The Operations nav badge now adds open errands to its
  attention count alongside projects, finalised-open quotes, overdue maintenance, open
  enquiries and unpaid invoices.
- The renderer reads `brief.errands` only when present, and resets the tile/panel/count in the
  no-brief branch, so it still renders against a brief from an older API.
- `tests/mcpWidget.test.ts`: the operations-snapshot case now drives an errand through
  `renderOperations` and asserts the tile, count, list and nav badge (now 4).

Read-only widget change: no server, API, schema or MCP-tool change.

## Daily brief: errands (home / on-the-way sector) (2026-10-01)

The daily brief now carries the home sector. It already digested tasks, reminders, projects,
quotes, asset maintenance, enquiries and invoices (all business); errands — "things to grab" —
were the missing home/on-the-way piece.

Completed:

- `GET /api/v1/brief` gains an `errands` section (OpenAPI first): `openCount`, `locationCount`
  (distinct place labels), and `open` — open errands ordered located-first grouped by place,
  then oldest first within a place, so one stop's items sit together. List capped at 5.
- The headline appends "N errands to run".
- `BriefController` reads the errand store alongside the other stores; `composeDailyBrief` stays
  pure (errands derived from the supplied list, never invented).
- `get_daily_brief` advertises the section in its MCP output schema (optional there, so the
  adapter still accepts a brief from an older API).
- Tests: `brief.test.ts` (ordering, distinct-place count, cap, singular/plural headline),
  `briefHttp.test.ts` (live headline incl. errands, still Ajv-validated against the OpenAPI
  `BriefResponse`), and the MCP e2e headline assertion.

Decisions:

- Grouped by place, not by due date: errands have no due date. The order mirrors the
  conversational pull ("I'm at Bunnings, what do I need?").
- Originally the brief/digest layer only; the errands dashboard panel followed in #678 (and
  the scheduled-jobs panel in #680), so the operations view now mirrors the brief sections.

## Quote drafting through chat (MCP), draft-only (2026-10-01)

Benny can now draft and edit quotes from a chat client, not only inspect them. Two MCP
tools wrap the existing documented quote-lifecycle routes.

Completed:

- `create_quote_draft` → `POST /api/v1/quotes`: creates revision 1 as a draft; the server
  derives totals. `update_quote_draft` → `PATCH /api/v1/quotes/{quoteId}/revisions/{revision}`:
  edits a draft under optimistic concurrency (caller passes the expected aggregate/revision
  versions from `get_quote`), refusing a stale or non-draft edit.
- OpenAPI first: `x-mcp-tool.exposed` flipped false → true for those two operations (annotations
  already matched `create`-shaped writes); `operationContract.ts` maps the two new tools. Exactly
  two scalar flips in the spec.
- `tests/mcpQuoteDrafting.test.ts`: tool registration/annotations, create and edit happy paths over
  stubbed HTTP, empty-patch refusal, and the Convex-unavailable 503 path. The MCP operation-contract
  test now enforces the new tools end to end.

Decisions:

- Draft-only. Review, finalize, fork, send and commercial-outcome dispatch or freeze official
  records and stay owner-driven off MCP (issue #658), alongside invoice issue/void/payment.
- The quote lifecycle is Convex-only. On the default JSON provider these tools (and the quote reads)
  return `503 Quote Lifecycle Unavailable`; the tools surface that as a tool error rather than
  fabricating a result.

Next: owner commissioning of a Convex deployment to make the quote surface live; pinned contract
drift follow-ups (#658).

## Dashboard: enquiries and unpaid invoices in the operations view (2026-10-01, #674)

The #670 brief carries open enquiries and unpaid invoices; the operator dashboard
widget now shows them.

- Two snapshot tiles: open-enquiry count and total owed (sum of unpaid `balanceDue`).
- Two list panels: open enquiries (most urgent first) and unpaid invoices (amount owed).
- The Operations nav badge counts open enquiries and unpaid invoices alongside projects,
  finalised-open quotes and overdue maintenance.
- Defensive: the renderer reads the sections only when present, so it still renders against
  a brief from an older API.

Read-only widget change: no server, API, schema or MCP-tool change. `tests/mcpWidget.test.ts`
drives `renderOperations` with an enquiries/invoices fixture and asserts the tiles, counts,
lists and nav badge.

## Daily brief: open enquiries and unpaid invoices (2026-10-01, #670)

The brief now opens each day with who is waiting on Benny and who owes him money.

Completed:

- `GET /api/v1/brief` gains two sections, OpenAPI first: `enquiries` (open count, counts by
  urgency, open list ordered emergency, urgent, standard, then longest waiting) and `invoices`
  (draft count, unpaid count, unpaid total, unpaid list oldest issue first). Lists are capped at 5.
- The headline adds "N open enquiries" and "N invoices unpaid" after its existing clauses.
- `get_daily_brief` advertises the new sections in its MCP output schema (optional there, so the
  adapter still accepts an older API).
- `tests/briefHttp.test.ts` now validates the live response against the OpenAPI `BriefResponse`
  schema, so contract and implementation can't drift apart silently.

Decisions:

- "Unpaid" means issued with `balanceDue > 0`. Drafts are counted separately; paid and void are excluded.
- No overdue flag: invoice `dueDate` is free text, so the brief does not guess at dates.

Next: owner decision on quote drafting through MCP (#658); pinned contract drift (#658).

## S4 closed denial-decision receipts (2026-09-23)

The unregistered S4 adapter now restores the executor's blocked
`not-authorized` decision receipts for rejected `notes.create` actions, on top
of the projects, notes, four-kind memory history, empty-attribute components,
and integer-scored risks it already admitted. Receipt keys and ids stay
verbatim, so `UuidRemapper` is not used. The decision key is not the primary
execution key: restore does not install a replay hit, renew an approval, or
schedule omega reconciliation. A later execute of the rejected action still
blocks and runs no tool. Verification returns `completeness: partial` and
`verifiedGroups: []`. `export-v4` does not seal `notesAndEvidence`.

Joint S4/S6 restore accepts these receipts only when the S6 copy matches the
classified S4 rows byte for byte.

Still refused: primary-key effect receipts, reconciliations (including live
leases), non-empty component attributes, constraint values, tasks, events,
development bindings, omega rows, and every live approval. No producer
classification exists for component `attributes` or constraint `value`, so
this slice does not invent an allowlist for those `v.any()` fields. See
[the S4 restore slice](architecture/backup-v4-s4-restore-slice.md).

Next:

1. Classify primary-key effect receipts together with an inert reconciliation
   representation that cannot renew a lease or authorise execution.
2. A producer-specific component-attribute or constraint-value subset, once a
   writer actually classifies one.
3. Keep development and omega edges out until they can be restored without
   minting completion authority. Development bindings also need the closed
   terminal orchestration subset in the same empty target.

## Business MCP tools: properties, enquiries, invoice drafts (2026-10-01, #658)

Benny's direction (1 Oct): Jarvis runs everything in Beez Treez except the physical
client work. The workshop (builds, build logs, upgrades, assets) and home
(tasks, reminders, errands, preferences) areas were already reachable through MCP.
Business was the gap: tested HTTP routes that no chat client could reach.

Completed:

- 15 MCP tools in `src/mcp/businessTools.ts`, each over an existing route: properties
  (CRUD), enquiries (list, get, create, update, close, convert to project), and
  invoices as drafts only (list, get, create, update).
- OpenAPI first: those 15 operations are now `x-mcp-tool.exposed: true`. No route,
  schema, store, persisted state or backup change.
- New guards: every declared tool needs a binding probe; OpenAPI exposed flags and
  annotations must match the registered MCP surface.
- `tests/mcpBusinessTools.test.ts` drives real MCP calls through the real HTTP app.

Decisions and trade-offs:

- Invoice issue, void and payments stay off MCP; they create official financial records.
- Quote lifecycle writes stay off MCP. The quote lifecycle contract keeps them
  unexposed, so changing that is Benny's call, not this mission's.
- Pre-existing drift is pinned, not silently fixed: `GET /api/v1/quotes`,
  `GET /api/v1/quotes/{quoteId}` and `POST /api/v1/settings/persistence/actions` are
  reached by MCP but unmarked; create/delete task and reminder tools disagree with
  the spec on `idempotentHint`.

Next:

1. Owner decision: allow quote drafting (create, patch draft) through MCP.
2. Add enquiries, unpaid invoices and quotes awaiting reply to the daily brief
   (contract first: `/api/v1/brief`).
3. Resolve the pinned annotation and exposed-flag drift.

## Acquisition plan, PR H (slice 6): live consultation path, dormant-first (2026-09-27)

Owner-approved live launch slice, built dormant-first. `src/acp/acpConsultation.ts`
composes the earlier pieces into one entry point:

- `createAcpConsultationFromEnv(deps)` resolves the worker config
  (`resolveAcpWorkerConfigFromEnv`) and returns `{ enabled, consult() }`.
  **Dormant:** construction launches nothing; a worker is spawned (via
  `spawnAcpChild` behind a `StdioAcpTransport`) only inside `consult()` and only
  when a peer is configured. Nothing in the governed execution path calls it yet
  — this delivers the ready path, not a change to live authority.
- **Unconfigured** (advisory overlay off): the governed approval alone decides,
  so ACP's absence doesn't block normal work. `requireConfiguredPeer: true` makes
  ACP mandatory — an unconfigured consult then fails closed (blocked).
- **Configured**: consults the peer and routes through the fail-closed
  AUTH-INV-05 gate — a valid `allow` still needs governed approval, `deny`
  vetoes, and a failed/invalid consultation (crash, timeout, flood, malformed,
  mismatched) blocks even with governed approval. The worker launches with the
  minimal credential-free env (`buildAcpChildEnv`); its own model/API egress is a
  separate governed concern (see `docs/operations/acp-worker-sandbox.md`), not
  broadened here.

`tests/acpConsultation.test.ts` proves: unconfigured → governed decides and
nothing spawns; `requireConfiguredPeer` → blocked when absent; **dormant** (no
spawn until `consult()`); resolved config reaches the spawner; allow needs
governed; deny vetoes; crash and malformed/mismatched block even with governed
approval. `npm run check` green.

Before enabling live in production: provision the worker env AND apply the
sandbox runbook, then wire `consult()` into the specific decision site — a
further, owner-gated step. Nothing launches a real worker until the env is set.

## Acquisition plan, PR H (slice 5): fail-closed consultation + child isolation (2026-09-27)

Security repair on the owner's review of merged #640 (ACP stdio transport). Two
high findings, both fixed:

- **Failed consultation no longer suppresses a veto.** `consultAcpPeer`
  previously mapped a transport throw / malformed / mismatched answer to
  `abstain`, which — with `governedApprovalPresent` — authorised. A crash,
  timeout, flood, or bad answer could therefore erase a veto. Now a failed or
  invalid consultation is **indeterminate**: it resolves to _not authorised even
  with governed approval_. Only an **explicit** `abstain` from a reachable peer
  defers to the governed decision (`normaliseResponse` returns `null` on
  failure; `consultAcpPeer` blocks on `null`). A hostile transport still can
  never manufacture an `allow`.
- **Child no longer inherits Jarvis's environment.** `spawnAcpChild` passed no
  `env`, so the worker inherited all of `process.env` (credentials included),
  cwd, and ambient network. New `buildAcpChildEnv` builds a minimal allowlisted
  env (PATH + explicit overrides only — no Jarvis credentials); `spawnAcpChild`
  takes `env`/`cwd` and sets `windowsHide`. The docstrings no longer overclaim
  "networkless child": the transport opens no network, but kernel-level egress
  isolation for the child is a host/provisioning concern (systemd sandbox /
  network namespaces, like PR F's egress policy) this Node adapter cannot
  enforce.

Tests: hostile-path stdio cases (timeout, crash, malformed, flood, mismatched
id) now assert not-authorised **with `governedApprovalPresent: true`** (the
veto-suppression regression guard); `acpTransport` proves failure/malformed/
hostile-getter block even with governed approval while an explicit `abstain`
still defers; `buildAcpChildEnv` proves ambient credentials are dropped and
overrides/PATH handled. `npm run check` green.

Live wiring stays gated: no worker is launched, and the live launch slice will
not proceed until the repaired exact head passes maintenance review and the
owner signs off.

## Acquisition plan, PR H (slice 4): ACP worker config resolver (2026-09-27)

Owner-approved, env-configurable worker launch config — the fail-closed resolver
that feeds `spawnAcpChild`, delivered before any live launch (like PR F's
credential resolver). Launches no process, opens no network, returns `null`
until provisioned; the worker's own model/API egress is a separate governed
concern and is untouched.

`src/acp/acpWorkerConfig.ts`:

- `resolveAcpWorkerConfigFromEnv(env, { prefix })` — reads `${prefix}_COMMAND`
  (required, trimmed, non-blank; default prefix `JARVIS_ACP_WORKER`) and
  `${prefix}_ARGS` (optional JSON array of strings; absent → `[]`). Returns
  `null` unless the command is present and non-blank and any args are a valid
  JSON array of strings. The `prefix` lets several workers (Claude, Codex) be
  configured independently.
- `AcpWorkerConfig` (exported from `acpStdioTransport.ts`) — `{ command, args }`,
  passed to `child_process.spawn` as literal argv with **no shell**, so an arg
  with spaces/metacharacters is one argument: no shell-injection surface.

`tests/acpWorkerConfig.test.ts` proves command+args resolution, empty-args
default, custom prefix, literal-argv (no shell splitting), blank-command
rejection, and fail-closed on missing command / malformed (non-JSON, non-array,
non-string-element) args.

Next H (owner go-ahead required): the live launch slice — wire
`resolveAcpWorkerConfigFromEnv` + `spawnAcpChild` + `StdioAcpTransport` into a
real consultation path, dormant until the env is set. No worker is launched
until Benny signs off.

## Acquisition plan, PR H (slice 3): ACP stdio transport (2026-09-26)

The first concrete `AcpTransport`, on the owner's decision: consult a locally
launched worker (Claude/Codex) over its stdin/stdout using the slice-2 framing.
**Networkless** — no HTTP, listeners, ports, or egress. (The worker's own
model/API egress is a separate governed concern and is untouched here.)

`src/acp/acpStdioTransport.ts`:

- `StdioAcpTransport` (implements `AcpTransport`) — spawns a fresh child per
  request, writes the framed `permission_request`, and resolves only with a
  response it decoded via `decodeAcpEnvelope` whose kind is `permission_response`
  and whose `requestId` matches. Everything else rejects fail-closed: malformed/
  non-JSON output, a mismatched id, a flood beyond `maxResponseLines`, a timeout
  (`DEFAULT_ACP_STDIO_TIMEOUT_MS`, injectable), or the child closing/crashing
  first. Lifecycle: the child is killed on settle.
- `spawnAcpChild` — the live adapter over `node:child_process` (stdin/stdout
  piped for frames, stderr inherited so worker logs can't contaminate framing).
  Not exercised by the offline tests, like PR F's live wiring.

AUTH-INV-05 preserved exactly: a rejection becomes `abstain` via `consultAcpPeer`,
so untrusted child output can never manufacture an `allow` (advisory, needs
governed approval); `deny` stays a veto. `tests/acpStdioTransport.test.ts` proves
allow+governed authorises, allow-alone does not, deny vetoes, contamination is
ignored, and mismatched/garbage/flood/crash/timeout all fail closed
(authorised=false without governed approval). Still **planned**, not promoted:
wiring real Claude/Codex workers onto this is the step that makes AUTH-INV-05
live.

Next H: wire the launched workers to this transport (real `spawnAcpChild`
worker command + lifecycle ownership), which needs owner sign-off on the worker
launch/config; the transport itself is done and networkless.

## Acquisition plan, PR H (slice 2): ACP wire framing contract (2026-09-26)

PR H slice 1 (ACP transport seam, #638) merged. This slice adds the
transport-agnostic wire format a concrete transport (stdio/HTTP, next slice)
will serialise — still no transport and no network.

`src/acp/acpMessage.ts`:

- `ACP_WIRE_VERSION` and `AcpWireEnvelope` — a versioned, discriminated envelope
  carrying exactly one of a permission request or a permission response.
- `encodeAcpEnvelope` / `decodeAcpEnvelope` — decode is **fail-closed**: it never
  throws and returns `null` for bad JSON, a wrong version, an unknown `kind`, or
  a missing/blank/mistyped field. Only known fields survive (a frame can't
  smuggle extra data downstream).

Security fit: a wire transport that receives an undecodable payload gets `null`
→ no usable response, and `consultAcpPeer` already treats a missing/malformed
response as `abstain`. The framing layer carries no authority — decoding a
response frame only yields the typed response, which still passes through
`resolveAcpAuthorization`. `tests/acpMessage.test.ts` proves round-trips,
fail-closed rejection of malformed frames, and that unknown fields are dropped.

Next H slice: the concrete wire transport (stdio or HTTP) that uses this
framing — **owner decision pending** on the transport model and its
network-egress boundary (mirroring PR F), before anything networked is wired.

## Acquisition plan, PR H (slice 1): ACP transport seam (2026-09-26)

Opens PR H (ACP transport) on the owner's direction to take the ACP path.
Contract-first, transport-agnostic, no wire and no network — the concrete
transport (stdio/HTTP) and its egress decision are a later slice (as with PR F).

`src/acp/acpTransport.ts` adds the seam that carries a peer permission
request/response and forces the answer through the AUTH-INV-05 gate:

- `AcpTransport` — the interface a transport implements
  (`requestPermission(request) → AcpPermissionResponse`); holds no authority.
- `consultAcpPeer({ transport, request, governedApprovalPresent })` — calls the
  transport, normalises the answer fail-closed, and routes it through
  `resolveAcpAuthorization`. The raw answer is never returned as authorisation.
- `InProcessAcpTransport` — a local, no-wire reference implementation for tests
  and co-located agents.

Fail-closed properties (tested in `tests/acpTransport.test.ts`): a well-formed
`allow` is inert without governed approval; a `deny` vetoes even with it; a
malformed/mismatched/thrown response is treated as `abstain`, so a broken or
hostile transport can never manufacture an `allow` (authority still requires the
governed approval) and can at most fail to veto.

AUTH-INV-05 stays **planned**: nothing live routes through the seam yet — this is
the abstraction the wire transport must implement. See
`docs/architecture/acp-transport-seam.md`. Next H slice: a concrete wire
transport + its network-egress decision, then wiring Claude/Codex onto ACP.

## Acquisition plan, PR F (auth/network hardening): scope the read plane to one repo (2026-09-26)

Follow-up on the owner's review of the merged PR F auth/network slice (#636),
which merged with three boundary defects. This slice closes all three:

- **Systemd-credential-only key.** `resolveGithubAppReadConfigFromEnv` no longer
  accepts an inline `JARVIS_GITHUB_READ_PRIVATE_KEY` or an arbitrary key path.
  The key is read only from `$CREDENTIALS_DIRECTORY/<name>` via the new
  `JARVIS_GITHUB_READ_PRIVATE_KEY_CREDENTIAL` name (bare file name, path
  traversal rejected). Missing `$CREDENTIALS_DIRECTORY` → fail-closed null.
- **Down-scoped, validated token.** `mintInstallationToken` now POSTs
  `{ repositories:[repo], permissions:{metadata,contents,issues,pull_requests:read} }`
  and validates the returned scope (`repository_selection` must be `selected`,
  repositories must match the configured repo, every permission must be `read`);
  a broader-than-requested token is refused.
- **Repository-fixed request paths.** New `src/development/githubReadEndpoints.ts`
  builds every path from the read tool + typed ids (PR/issue number, commit SHA),
  fixed to the configured `owner/repo` (`JARVIS_GITHUB_READ_REPOSITORY`), with an
  `assertWithinRepository` backstop. `GithubReadPlaneClient.read` takes
  `{ tool, params }` — the caller can no longer supply a raw path, so it cannot
  reach another repository or a non-repo endpoint.

Tests added/updated: `githubReadEndpoints.test.ts` (repo parse, per-tool builders,
param validation, allowlist↔builder lockstep, repo-scope backstop);
`githubReadAuth.test.ts` (systemd-credential resolution, inline-key removal,
down-scope request body + returned-scope validation); `githubReadPlaneSurface.test.ts`
(typed-params reads, repo-fixed URL, param-validation-before-mint). Still dormant
and fail-closed until Benny provisions the App + sets the four env vars. Note:
the bound repository is provisioning config (owner sets the exact slug); the code
does not hard-code it.

## Acquisition plan, PR F (auth/network slice): GitHub read-plane boundary (2026-09-26)

Live-boundary slice for PR F, on the owner's auth/network decision. The acquired
GitHub read plane authenticates as a **dedicated read-only GitHub App** (never
the governed merge token `JARVIS_GITHUB_TOKEN`) and can reach exactly one host:

- `src/development/githubReadEgress.ts` — hard-coded `GITHUB_API_ORIGIN`
  (`https://api.github.com`); `assertGitHubApiUrl` refuses any other host,
  scheme, port, embedded credential, or cross-host redirect (fail-closed);
  `guardedGitHubFetch` forces `redirect: "error"` and re-checks the response
  origin.
- `src/development/githubReadAuth.ts` — `resolveGithubAppReadConfigFromEnv`
  (fail-closed: null unless App id, installation id, and a PEM key are all
  present; systemd credential file or inline); RS256 App-JWT signing;
  `mintInstallationToken` mints a short-lived token over the egress guard and
  never logs/persists the key or token (errors carry only the HTTP status).
- `src/development/githubReadPlaneClient.ts` — binds the three boundaries:
  allowlist + `assertGitHubReadOnly` tool check, egress-guarded target, and an
  in-memory-only short-lived token. Reads only; no write/merge/approve method.

Tests (`githubReadEgress`, `githubReadAuth`, `githubReadPlaneSurface`) prove both
boundaries offline: the surface has no write/merge/approve op, and requests
cannot escape `api.github.com`. Live use awaits Benny provisioning the App +
egress allowlist (see `docs/architecture/github-read-plane-boundary.md`). The
code merges dormant and fail-closed until then.

## Acquisition plan, PR G (slice 1): ACP authority contract (2026-09-26)

Contract-first slice opening PR G (ACP transport abstraction). `src/acp/acpContract.ts`
declares the ACP permission-response shape and `resolveAcpAuthorization`, the
gate encoding AUTH-INV-05 ("an ACP permission response becomes authoritative by
itself"): a peer's ACP `allow` never authorises on its own — an independent
governed approval is required — and an ACP `deny` is a veto that governed
approval cannot override. `acpResponseAloneAuthorises` is the always-false
constant that states the rule outright.

`tests/acpContract.test.ts` proves: no ACP decision authorises alone; an `allow`
without governed approval is refused; authorisation happens only with governed
approval present (and the outcome credits the governed boundary, not ACP); a
`deny` vetoes even with governed approval; `abstain` defers entirely to the
governed decision.

AUTH-INV-05 stays **planned**, not promoted: no ACP transport exists yet, so
nothing routes through this gate — promoting it would overclaim. This is the
rule the transport must obey; wiring Claude/Codex onto ACP (PR H) is the slice
that makes it live and lets AUTH-INV-05 advance. No network, no transport, no
external dependency in this slice.

## Acquisition plan, PR F (slice 1): GitHub read-plane safety contract (2026-09-26)

Contract-first slice delivering PR F's gate ("merge and write tools do not
exist") before any live GitHub wiring. `src/development/githubReadPlane.ts`
declares `GITHUB_READ_PLANE_TOOLS` (the read-only tools the plane may expose)
and a fail-closed classifier: a tool is read-only only if it starts with a read
verb (get/list/search/read, after an optional `github` namespace token) and
carries no mutation/authority token anywhere; `assertGitHubReadOnly` refuses
everything else. Unrecognised names are treated as writes.

`tests/githubReadPlane.test.ts` proves every declared tool is read-only; that
merge/create/update/delete/approve/comment/dispatch/push names — including a
`get_and_merge` name that starts with a read verb but hides a merge token — are
refused and absent from the allowlist; and that empty/unknown names fail closed.

Scope boundary (stated): no live GitHub API calls, no credentials, no network —
this freezes the reads-only boundary the future live wiring must obey (expose
only `GITHUB_READ_PLANE_TOOLS`; route candidate names through
`assertGitHubReadOnly`). Merging/approving stay owner-only via the governed
boundary (AUTH-INV-01); acquiring GitHub reads must not open a side door around
that. The live read wiring — and its GitHub auth/credential + network decision —
is a later slice, deliberately deferred.

## Acquisition plan, PR E (slice 2): enforce the capability guard at the callTool boundary (2026-09-26)

Wires McpCapabilityGuard into the live MCP server, per Benny's decision: the
deployment's static config is the hard capability ceiling
(`configured tools → guard → callTool → allow/deny`), built so the grant source
is replaceable later (`effectiveGrant = configuredCeiling ∩ sessionGrant` when
session auth arrives — a token can only narrow, never widen).

- `config.ts`: `JarvisMcpConfig.capabilities` + `JARVIS_MCP_CAPABILITIES` env
  (comma allowlist). Unset ⇒ whole surface (behaviour unchanged); set ⇒ narrows.
- `capabilityGuard.ts`: `resolveMcpCapabilityGrant(capabilities?)` resolves the
  ceiling to a concrete grant (default = whole surface; unknown tool throws).
- `guardedMcpServer.ts`: `bindCapabilityGuard(server, guard)` wraps
  `server.registerTool` once, so every tool (all 64 `registerAppTool` calls, no
  per-tool edits) is guarded; a denied call returns `isError` and never runs the
  real handler, so it never reaches the operator API. Per Benny's requirement,
  the guard is **fed a resolved grant** — it does no config lookup — preserving
  the seam for session-scoped grants.
- `server.ts` / `httpServer.ts`: `createJarvisMcpServer(client, guard?)`; the
  HTTP entrypoint resolves the guard once at startup (fail fast on a bad
  allowlist) and passes it in. Callers without a guard (unit tests) keep the
  full surface, so the 91 existing MCP tests pass unchanged.

`tests/mcpCapabilityEnforcement.test.ts` proves a denied tool's handler never
runs and the caller gets an error, a granted tool works, config parsing, and
grant resolution/validation. AUTH-INV-03 gains this as evidence.

AUTH-INV-03 stays **guarded**, not enforced: the per-session guard is now real
and enforced, but the MCP-to-OpenAPI subset mapping it also rests on is still a
name-based static check, so promoting the whole invariant would overclaim.
Next: the auth-token session grant (`∩ sessionGrant`) is deferred until session
identity/authentication has its own authority contract — a deliberately
separate design, not this slice.

## Acquisition plan, PR E (slice 1b): make the grantable MCP surface immutable (2026-09-26)

Follow-up to slice 1 (#631). The independent review's medium finding —
`GRANTABLE_MCP_TOOLS` was an exported `Set` typed `ReadonlySet`, mutable at
runtime — landed correctly, but #631 merged at the pre-fix commit before the fix
push was included, so main shipped the mutable export. This re-applies the fix as
a fresh change: the set is module-private, and membership is exposed only through
`isGrantableMcpTool()` and `grantableMcpTools()` (a fresh sorted copy), so there
is no exported handle to `.add()`/`.clear()` the surface.
`tests/mcpCapabilityGuard.test.ts` adds a runtime-mutation regression test.

## Acquisition plan, PR E (slice 1): McpCapabilityGuard core (2026-09-26)

Adds the per-session capability guard AUTH-INV-03's gap names as missing
("Checks the declared MCP-to-OpenAPI mapping by path name; no per-session
capability guard yet"). `src/mcp/capabilityGuard.ts` is a fail-closed decision
function: a session may invoke only the tools its granted capability set names;
an unknown tool, a tool outside the grant, and an empty grant all deny.

It cannot widen the MCP surface — the universe of grantable tools is exactly the
keys of `MCP_TOOL_OPERATIONS` (already proven a strict OpenAPI subset carrying no
approve/execute/revoke/merge/deploy operation), and constructing a guard with an
unknown tool name throws rather than silently ignoring it, so a stale grant is a
loud error, not a quiet hole. `tests/mcpCapabilityGuard.test.ts` is the
adversarial suite: empty grant denies everything, case/whitespace variants and
non-surface names deny as unknown, an authority operation can't even be granted,
and a full grant still denies anything off-surface.

Scope boundary (stated, not hidden): the guard is **not yet wired** into the
live `callTool` path, so AUTH-INV-03 stays **guarded** and this is not cited as
its evidence yet. Enforcement needs two things the next slice must decide and
build — a per-session grant source (the HTTP transport runs with
`sessionIdGenerator: undefined`, i.e. no session identity today; where a grant
comes from — config, an auth-token claim — is a real design choice) and
per-handler interception in `createJarvisMcpServer`. This slice lands the
reusable, fully-tested decision core first.

## Acquisition plan, PR D (slice 1): MCP SDK behind a Jarvis adapter boundary (2026-09-26)

Establishes the adapter boundary PR D calls for. `src/mcp/sdkAdapter.ts` is now
the single module in the MCP server plane that imports
`@modelcontextprotocol/sdk` (the `McpServer` and `StreamableHTTPServerTransport`
surface Jarvis uses); `server.ts`, `httpServer.ts` and `persistenceSettingsTools.ts`
import those from the adapter instead. `tests/mcpSdkAdapter.test.ts` scans every
`src/mcp` module's import graph (via the TypeScript AST) and fails if any module
other than the adapter imports the SDK directly, and also fails if the adapter
stops importing the SDK (so the guard can't pass vacuously).

Accuracy note: the plan names "MCP SDK v2", but the latest published
`@modelcontextprotocol/sdk` is still 1.x (1.30.1). This slice is the
preparation that makes a future SDK major a one-file change; it is **not** a
version bump, and I did not pretend to adopt a v2 that does not exist. The
adapter is a pure re-export, so existing MCP behaviour is unchanged — the 91
MCP + authority tests pass as before. It deliberately leaves
`@modelcontextprotocol/ext-apps` (a separate acquired package) and the
client-side smoke tooling under `src/tools/` alone.

Next in PR D / PR E: narrow the adapter surface to a Jarvis-shaped API and build
`McpCapabilityGuard` (PR E, AUTH-INV-03) on this chokepoint.

## Acquisition plan, PR C (slice 4): mission-chain reconstruction gate (2026-09-26)

Delivers the plan's "given one missionId, reconstruct the chain" gate as a
tested contract capability. `telemetryContract.ts` gains `reconstructMissionChain(events, missionId)`,
which returns the events naming that mission — in recorded order, each paired
with its `correlationOf` projection — so the
request→decision→agent→tool→activity→effect spine can be followed by joining on
the finer ids. An event with no `missionId`, or a different one, is excluded: a
correlation id is never a free-floating value. `tests/telemetryContract.test.ts`
proves the join includes only the target mission's events and excludes a
second mission's and an unattributed event.

The "attach correlationOf to emitted events" half needs no emitter change: the
correlation fields are guaranteed non-sensitive (`isSensitiveTelemetryKey`
returns false for each), and slices 2–3 route both emitters (PostHog #623,
Sentry #628) through key-based redaction that preserves non-sensitive keys — so
any correlation id present in an event's properties/tags already survives to the
sent payload intact.

Scope boundary (stated, not hidden): the live boundary emitters
(`captureHttpBoundary`, `captureMcpBoundary`, reconciliation observer) are
request/cycle-scoped and carry no `missionId` today, so there is no
mission-scoped event stream to join yet. Populating one belongs to the
OTel-wrapped, mission-scoped emitter the contract header describes, threaded
through the orchestration/activity layers — a later slice, not this one. This
slice makes the reconstruction semantics real and tested so that emitter can
rely on them.

## Acquisition plan, PR C (slice 3): route the Sentry emitter through key-based redaction (2026-09-26)

Mirrors the PostHog wiring (#623) for the second emitter. `sentry.ts`'s
`tagsFor` now masks any sensitively-named tag (`isSensitiveTelemetryKey`) with
the contract's `REDACTED` marker before the tag charset filter, so a caller's
`serviceToken`/`authorization`/`apiKey` tag cannot leave under a sensitive name
even when its value would pass the charset filter. This complements the existing
value-based secret redaction on error messages (known-secret strings in free
text); the two are orthogonal. Reserved tags (operation, route, method,
request_id, outcome) are never sensitive and are unaffected.

Scope note: measurements stay as-is — they are numeric and keyed by a
charset-validated name, so a number under a sensitive name is not a secret leak.
`tests/sentry.test.ts` adds a case asserting a `serviceToken` tag whose value
would pass the charset filter is masked while a benign `region`/`shard` tag
survives.

Remaining in PR C: attach `correlationOf(...)` to emitted events and prove the
reconstruct-from-missionId gate (given one missionId, join the full
request→decision→agent→tool→activity→effect chain).

## Acquisition plan, PR B: bind PASS-15 as AUTH-INV-04 evidence (2026-09-26)

PASS-15 (#626) proved the worker-versioning half of AUTH-INV-04 at runtime but
the authority contract did not yet record it. This slice adds a
`suite: "temporal-pass"` evidence entry on AUTH-INV-04 citing
`tests/pass/worker-versioning-ramp.test.ts`, so `tests/authorityContract.test.ts`
now fails if that proof is deleted or renamed, and rewrites the invariant's
`gap` to state precisely what is now runtime-proven (no-approval-credential +
no-silent-code-migration) versus still static (the governed-boundary reference
scan).

AUTH-INV-04 stays **guarded**, not enforced: the governed-boundary half is still
a static scan with no runtime enforcement point, and promoting the status would
overclaim. That promotion remains PR B's last versioning-related item, gated on a
runtime guarantee that a Temporal activity's real side effects can only cross the
governed execution boundary (ΩΣ / ToolAction / claim / receipt / reconciliation).

## Acquisition plan, PR B: worker deployment versioning ramp proof (PASS-15) (2026-09-26)

With local Temporal validation unblocked (#625 let the PASS Tier-1 tests reuse
a pinned CLI via `TEMPORAL_CLI_PATH`), this slice adds the runtime proof for
Worker Deployment Versioning that the build-identity machinery (#618) only had
unit tests for.

`tests/pass/worker-versioning-ramp.test.ts` (PASS-15, Tier-1) drives two real
workers on one task queue, each registered under a distinct immutable build
identity built by the _shipped_ `resolveWorkerDeploymentOptions`
(`temporal/buildIdentity.ts`), against a real dev server. It ramps the
deployment's Current Version v1→v2→rollback and observes, via
`DescribeWorkflowExecution.versioningInfo`, that:

- an execution started under v1 stays PINNED to v1 after v2 becomes Current
  (and completes on the still-running v1 worker — not merely an unchanged
  label);
- an execution started after the ramp pins to v2;
- an execution started after the rollback pins back to v1.

This is the runtime half of AUTH-INV-04 ("a Temporal worker cannot migrate
live workflows onto new code on its own"): the config's immutability is
unit-tested in `tests/temporalWorkerBuildIdentity.test.ts`; PASS-15 shows the
server actually honours it. Validated locally: full PASS suite 29/29 green
against Temporal CLI v1.9.1; `npm run check` green. `createPassTestEnv`'s
`TEMPORAL_CLI_PATH` handling was factored into a shared `createLocalTemporalEnv`
helper the new test reuses.

Still parked in PR B (needs more than this slice): promoting AUTH-INV-04 to
`enforced` (the governed-boundary runtime guarantee is the other half), and
deciding whether `temporal-pass` runs on every PR.

## Temporal environment readiness (#621) (2026-09-26)

Benny confirmed that a Temporal environment exists for Jarvis. The PASS client,
worker and orchestrator now share one resolver, and
`npm run temporal:readiness` provides a read-only, source-SHA-bound connection
probe without exposing the endpoint or namespace.

The probe keeps `configured`, `reachable` and `commissioned` separate.
Reachability never claims commissioning evidence. The deferred replay and
v1 -> v2 -> rollback gates still require their own live proof.

## Acquisition plan, PR C (slice 2): route the PostHog emitter through redaction (2026-09-26)

PR C slice 1 (#622, telemetry contract) merged. This slice wires the contract
into the first emitter. `EnabledPostHogTelemetry.send` now passes
`event.properties` through `redactTelemetryAttributes` before building the
request body, so a sensitively-named property from any caller is masked at the
emit boundary rather than trusted to be absent. `source_version` and
`$geoip_disable` are added after and are not sensitive.

Jarvis's own capture helpers only build bounded, non-sensitive properties, so
this is defense-in-depth at the boundary, not a fix for a known leak.
`tests/posthogRedaction.test.ts` captures an event carrying a `serviceToken`
property and asserts the sent body masks it while keeping benign fields; the
existing `tests/posthog.test.ts` still passes. Both run in `npm run check`.

Next in PR C:

1. Route the Sentry emitter's structured fields through the same key-based
   redaction (it already does value-based secret redaction on messages).
2. Attach `correlationOf(...)` to emitted events and prove the reconstruct gate:
   given one missionId, join the full chain.

PR B remainder stays parked on a Temporal dev env (replay fixtures, v1->v2->
rollback, governed-boundary -> AUTH-INV-04 `enforced`).

## Acquisition plan, PR C (slice 1): telemetry correlation + redaction contract (2026-09-26)

PR B slices 1-3 merged (#618/#619/#620). PR B's remaining pieces (replay
fixtures, v1->v2->rollback, the governed-boundary half of AUTH-INV-04) need a
live Temporal dev server. Benny has confirmed that a Temporal environment exists
for Jarvis; #621 adds the readiness boundary needed to verify it without
inventing commissioning evidence. PR C remains server-free and fully testable in
`npm run check`.

Added `src/observability/telemetryContract.ts` (contract-first, like PR A;
not yet wired into `posthog.ts`/`sentry.ts`):

- `TELEMETRY_CORRELATION_FIELDS`: the canonical join keys (missionId, workflowId,
  runId, candidateSha, approvalCycle, effectId, activityId, toolCallId,
  agentSessionId, workerBuildId), so one mission's request -> decision -> agent
  -> model -> tool -> activity -> effect chain can be reconstructed.
- `isSensitiveTelemetryKey` + `redactTelemetryAttributes`: key-based redaction
  that masks credentials/tokens, secrets, passwords, api keys,
  authorization/bearer, cookies, prompts, full tool arguments and email/PII by
  attribute key (recursively; correlation fields exempt; input not mutated).
  This is complementary to the existing value-based secret redaction, not a
  replacement.
- `correlationOf`: extracts the correlation subset as the mission join key.

`tests/telemetryContract.test.ts` (6 cases) runs in `npm run check`.

Next in PR C (later slices):

1. Route `posthog.ts`/`sentry.ts` (and future emitters) through
   `redactTelemetryAttributes`, and attach `correlationOf(...)` to events.
2. Prove the reconstruct gate: given one missionId, join the full chain.

PR B remainder uses the available Temporal dev environment once #621 readiness is verified:

1. #572 histories as replay fixtures; deterministic replay in CI.
2. v1 -> v2 -> rollback proof.
3. Governed-boundary runtime guarantee -> AUTH-INV-04 `enforced`.

## Acquisition plan, PR B (slice 3): worker version visible in evidence (2026-09-26)

PR B slices 1 (#618, immutable build identity) and 2 (#619, runtime
no-approval-credential guard) merged. This slice satisfies the PR-B gate line
"worker version is visible in evidence" — the server-free part of PR B that is
fully testable in `npm run check`.

`buildIdentity.ts` adds `describeWorkerVersion(options)` returning
`WorkerVersionEvidence` (`{ versioned: false }` when versioning is off, else the
pinned `deploymentName`/`buildId` plus Temporal's canonical
`deploymentName.buildId` string via `toCanonicalString`) and
`formatWorkerVersionEvidence(evidence)` for a one-line summary. `worker.ts` logs
that line at startup — CI and the Tier-2 process harness already capture worker
stdout, so the exact registered version (or "unversioned") is now recorded.
`tests/temporalWorkerBuildIdentity.test.ts` covers both branches in the fast
suite.

Still deferred in PR B because they need a live Temporal dev server (absent in
this sandbox) or a design decision:

1. #572 torture histories as replay fixtures; deterministic old-history/new-code
   replay in CI.
2. v1 -> v2 -> rollback proof with worker versioning.
3. Runtime governed-boundary guarantee for activities (the second half of
   AUTH-INV-04), then move AUTH-INV-04 to `enforced`. Needs a design decision on
   what boundary enforcement looks like inside the worker.
4. Decide whether the `temporal-pass` job runs on every PR (it gates
   AUTH-INV-06..09).

## Acquisition plan, PR B (slice 2): runtime no-approval-credential guard (2026-09-25)

PR B slice 1 (#618, immutable worker build identity) merged. This slice adds
the first _runtime_ piece of AUTH-INV-04.

`src/preview/temporalPass/temporal/workerAuthority.ts`:
`assertWorkerHoldsNoApprovalCredential(env)` throws `WorkerAuthorityError` if
`JARVIS_APPROVAL_TOKEN` or `JARVIS_APPROVAL_TOKEN_PREVIOUS` is set (blank or
whitespace counts as unset). `worker.ts` calls it before connecting, but only
when versioning is on (`resolveWorkerDeploymentOptions` returned options) — the
production posture — so the unversioned torture tests are unchanged. A versioned
worker that carries an approval credential now fails closed at startup instead
of trusting that the token "isn't used" (JARVIS-007).

The guard names the approval-token env vars, so the AUTH-INV-04 preview scan in
`tests/authorityContract.test.ts` now allowlists it alongside the two governed
approval-boundary modules, with a narrowness check: any _other_ preview module
naming the token still fails the scan, and removing the guard from the allowlist
trips it (both mutation-checked). `tests/temporalWorkerAuthority.test.ts` (4
cases) runs in `npm run check`; it is added as AUTH-INV-04 evidence.

AUTH-INV-04 stays `guarded` (PR B): this is the "no approval credential" half.
The other half — activities reach external effects only through the governed
boundary — is still a static reference scan. Promoting AUTH-INV-04 to `enforced`
waits on a runtime guarantee for that half.

Next in PR B (needs the Temporal test server):

1. #572 torture histories as replay fixtures; deterministic old-history/new-code
   replay in CI.
2. v1 -> v2 -> rollback proof with worker versioning.
3. Runtime governed-boundary guarantee for activities, then move AUTH-INV-04 to
   `enforced`.
4. Decide whether the `temporal-pass` job runs on every PR (it gates
   AUTH-INV-06..09).

## Acquisition plan, PR B (first slice): immutable Temporal worker build identity (2026-09-25)

PR A merged (#617). Starting PR B with the piece that everything else in it
hangs off: a worker build identity that is a concrete, immutable git commit and
never a mutable tag such as `latest`.

Added `src/preview/temporalPass/temporal/buildIdentity.ts`:

- `resolveWorkerBuildIdentity(env)` returns a Temporal `WorkerDeploymentVersion`
  `{ deploymentName, buildId }`. `buildId` is the full 40-hex git SHA (from
  `JARVIS_BUILD_SHA`, else `GITHUB_SHA`), prefixed with `JARVIS_BUILD_RELEASE`
  when set (`release-<sha>`) so one commit released twice yields distinct build
  ids. It fails closed — `WorkerBuildIdentityError` — on a missing SHA, a
  mutable ref (`latest`, `HEAD`, `main`, `dev`, …), an abbreviated or non-hex
  SHA, or a deployment name / release id containing `.`, whitespace or a mutable
  tag. `.` is barred because Temporal's canonical version string is
  `deploymentName.buildId`.
- `resolveWorkerDeploymentOptions(env)` returns `undefined` unless
  `JARVIS_TEMPORAL_VERSIONING` is truthy, so the existing PASS torture tests and
  any unversioned single-worker preview are unchanged. When versioning is
  requested the build identity is mandatory (fail closed, never a silent
  unversioned fallback) and the behaviour is `PINNED`: a worker only runs
  workflows started on its exact version, so a redeploy cannot migrate live
  workflows onto new code without an explicit ramp.

`worker.ts` consumes it and only sets `workerDeploymentOptions` when versioning
is requested. The module imports only `@temporalio/common` (not
`@temporalio/worker`), so `tests/temporalWorkerBuildIdentity.test.ts` (11 cases)
runs in `npm run check`, not just the path-filtered `temporal-pass` job. The
module sits in the preview import closure, so AUTH-INV-04's scan already covers
it; no scan change needed.

Next in PR B (not in this slice, needs the Temporal test server):

1. Turn the #572 torture histories into replay fixtures and require
   old-history + new-code deterministic replay in CI.
2. Prove v1 → v2 → rollback with worker versioning against a real server.
3. Turn AUTH-INV-04 from a static scan into a runtime guarantee: the versioned
   production worker holds no approval credential, and activities reach effects
   only through the governed boundary. Then move AUTH-INV-04 from `guarded` to
   `enforced` in the authority contract.
4. Decide whether the `temporal-pass` job runs on every PR (it gates
   AUTH-INV-06..09).

## Authority-first acquisition plan, PR A: authority contract (2026-09-25)

Benny set the direction: acquire proven components (Temporal production
patterns, OpenTelemetry, MCP v2, GitHub MCP read plane, ACP, speech, sandboxes)
only underneath Jarvis authority. No acquired component becomes Jarvis
authority. PR A fixes that rule in code before anything is integrated. It does
not change runtime behaviour.

Added `src/governance/authorityContract.ts`. It declares layer ownership:
Development, ΩΣ, Temporal, ACP, MCP, external agents, and Benny (merge,
production deployment, authority-policy change). It also declares eleven
invariants, AUTH-INV-01 to AUTH-INV-11:

- 6 `enforced`: tests exercise the real refusal;
- 3 `guarded`: a static or name-based tripwire only. AUTH-INV-02 moves to PR M,
  AUTH-INV-03 to PR E and AUTH-INV-04 to PR B;
- 2 `planned`: AUTH-INV-05 for PR G and AUTH-INV-11 for PR M.

`tests/authorityContract.test.ts` fails
the build in any of these cases:

- a responsibility has two owners;
- Benny's three responsibilities move;
- an invariant cites an unknown `JARVIS-*` law;
- an enforced invariant's cited test is renamed or removed;
- a planned invariant is not tracked below.

It also adds five checks against current code:

- MCP reaches no approve, execute or revoke operation and has no merge or
  deploy tool;
- no deployment operation exists in the operator API or in MCP;
- the governed merge requires an exact 40-hex reviewed SHA and risk 4 or higher;
- the Temporal PASS preview never references the approval token, calls
  `.approve(` or imports the HTTP layer;
- an unadvertised MCP tool such as `merge_pull_request` is refused before any
  operator API call.

Both guards were mutation-checked. The build fails if `.approve(` is added to
the preview, or if a cited PASS test title changes.

`JARVIS_CONSTITUTION.md` is unchanged, because constitutional changes need
operator authority (JARVIS-010). See
[authority contract](architecture/authority-contract.md). That note also lists
what this evidence does not prove. Most candidate-SHA, approval-cycle and replay
evidence is in `tests/pass/`. Those tests run only in the path-filtered
`temporal-pass.yml` job, not in `npm run check`.

| PR  | Work                                                  | Merge gate                           | Tracks                     |
| --- | ----------------------------------------------------- | ------------------------------------ | -------------------------- |
| A   | Authority contract and invariant tests (this entry)   | existing checks green                | AUTH-INV-01 to AUTH-INV-11 |
| B   | Temporal Worker Versioning, replay fixtures, rollback | replay, restart and rollback proof   | AUTH-INV-04                |
| C   | Jarvis OTel correlation and redaction contract        | no sensitive leakage                 |                            |
| D   | MCP SDK v2 behind a Jarvis adapter                    | existing MCP behaviour passes        |                            |
| E   | `McpCapabilityGuard`                                  | adversarial MCP suite                | AUTH-INV-03                |
| F   | GitHub MCP read plane                                 | merge and write tools do not exist   |                            |
| G   | ACP transport abstraction                             | Codex and Claude contract suite      | AUTH-INV-05                |
| H   | Move Claude and Codex onto ACP                        | shadow parity                        |                            |
| I   | Temporal OpenAI Agents bounded pilot                  | replay, restart and effect tests     |                            |
| J   | Saga compensation primitive                           | crash-boundary proof                 |                            |
| K   | Sherpa voice substrate                                | measured latency and accuracy        |                            |
| L   | Voice → Jarvis authority wiring                       | hardware safety tests                |                            |
| M   | Isolated sandbox executor                             | escape, network and credential tests | AUTH-INV-02, AUTH-INV-11   |

The plan names upstream versions and statuses that were not checked in this
session: MCP TypeScript SDK v2 and its Fastify package; ACP v1 being stable and
v2 experimental; Temporal OpenAI Agents being experimental; the GitHub MCP
read-only precedence; and sherpa-onnx Node streaming support. Check each one
against the upstream source in the PR that adopts it.

Next:

1. PR B: move the PASS torture histories into replay fixtures, bind the worker
   build ID to the git SHA, and prove v1 → v2 → rollback. Decide whether the
   `temporal-pass` job runs on every pull request, because AUTH-INV-06 to
   AUTH-INV-09 depend on it.
2. When PR B adds a production Temporal tree, extend the AUTH-INV-04 static scan
   to cover it.
3. PR C: add the correlation-field and redaction contract before any new
   integration emits telemetry.

## Baseline health check and two loose-end fixes (2026-09-24)

Phase 0 orientation session: ran `npm ci` and a full `npm run check` on
`main` after PRs #572 (Temporal PASS preview), #576, and #584 (dependabot
bumps) merged. `tsc`, ESLint, Prettier, hygiene, and OpenAPI lint are all
clean. The 5 `tests/outlookOnboarding.test.ts` failures already tracked as
"known, pre-existing" across many prior PR evidence sections were confirmed
by direct inspection to have one root cause in this sandbox: no IPv6
loopback (`listen EAFNOSUPPORT: address family not supported ::1`), which
cascades into the 4 tests sharing the same dual-address-family setup helper.
This is a sandbox limitation, not a code defect, and does not reproduce in
this repo's GitHub Actions runners.

Found one real gap while establishing that baseline: `"test": "npm run
test:node && npm run test:convex"` short-circuits on the first failure, so
in this same sandbox the known Node-side failure was silently skipping the
entire Convex/vitest suite (45 files, 435 cases) on every `npm run check`
run — a real regression there could hide behind the same known failure.
Fixed in a separate PR (`claude/fix-test-runner-short-circuit`, not this
one) by reusing the `concurrently` pattern `check:static` already uses for
the identical reason: both suites now always run, and the combined exit
code still reflects either one failing.

Also removed `addNote` and `priorityRank` from `PersonalTraitsService`
(`src/runtime/personalTraitsService.ts`) per this file's own prior "Next
steps" note: confirmed zero references anywhere in source or tests (only
`dailyBrief`/`motivation` are wired into `cli.ts`), so this was genuinely
dead code rather than an unshipped feature.

Next:

1. Apply the same `concurrently` fix to `test:coverage`'s identical `&&`
   chain when Convex coverage reporting is actually combined (see the
   existing "Convex test coverage measurement" note below).
2. Continue through the "Next steps" list below in priority order; nothing
   in this session's two fixes blocks or changes that ordering.

## Settings → Limits, G4 read model (2026-09-24)

Settings shell order for this tip is General, Credentials, Persistence, Limits, Danger zone. Limits is a loopback page at `GET /settings/limits` and a console tab. The durable quota store is not selected, so every provider resource (API/provider rate, concurrency, storage/backup, retention, delivery) is UNKNOWN, hard stops read “No hard stop”, and the reset period is Unknown. The HUD shows one NOW chip, `Limits · UNKNOWN`, linking to `/settings/limits`. It is not editable. Typed confirmation explains blast radius and does not save. There is no seats, billing, paywall, notifications, or sessions tab, and no team-admin path.

Next:

1. Choose the durable quota store before any write or enforcement path.
2. Keep the NOW chip as one projection of the worst real reading. Do not paint OK from an unread store.
3. Dual clear of the previous four-tab shell remains owed outside this tip.

## Settings → General, timezone A0 (2026-09-24)

Operator console Settings → General shows the effective IANA timezone from
`inspectReminderTimezone`, the same resolver reminder normalization uses.
Source is `JARVIS_TIMEZONE` (`.env.local`) or the machine zone. An invalid
configured zone stays invalid: the read model does not substitute the machine
zone, and reminder commands still fail closed. In-app timezone write (A1) is
not implemented. Theme, contrast, and reduce-motion are console-local
`console.*` keys with an explicit Save. They are not durable preferences and
do not change CLI output. There is no account profile and no console-home
control.

Next:

1. A1 timezone write only after a durable preference or env-reload contract exists.
2. Keep display preferences out of `jarvis-preferences` unless a backup contract names `console.*`.
3. Persistence and Credentials settings stay on their own pages.

## Settings → Danger zone, Phase A (2026-09-24)

Settings uses one shell: General, Credentials, Persistence, Danger. Danger is
the only End path. Confirm strings are `END OVERLAP`, `END APPROVAL OVERLAP`,
`END DELIVERY OVERLAP`, `RESET JSON`, and `CLEAR LOCAL`. Credentials links to
`/settings/danger#service`, `#approval`, and `#delivery` on those End cards and
does not remove a previous token.

Reset quarantines `jarvis-state.json` with the runtime `.corrupt-*` rename and
does not call Convex. Clear local quarantines the core, memory, and business
JSON files only, and only after a backup verify receipt from the last 24 hours
or one explicit skip. Backup on this page is a link to Persistence Backup.
`npm run backup -- verify` writes `<archive>.jarvis-verify.json` beside the
archive. The page does not store a Bearer token in sessionStorage. A live lock,
a symlink that leaves the data directory, and a permission error are named
refusals. There is no Convex owner wipe.

Next:

1. Keep Convex owner wipe out of Settings until an empty-target design exists.
2. Serve a loopback Persistence page at `/settings/persistence#backup` if the console tab is not the operator's browser.
3. Keep display preferences out of danger-zone actions.

## Totality caller-disconnect cancellation (2026-09-23)

Request-bound Totality work now stops when the HTTP caller disconnects.
`POST /api/v1/totality/reason` binds an in-process `AbortSignal` to the Fastify
response and passes it through `TotalityPipeline.run` into the OpenAI and Gemini
reasoners and their bounded response readers. A provider timeout stays a
provider timeout. Disconnect that can still be written is HTTP 499
`totality-caller-disconnected`.

Explicitly durable delegated jobs are admitted only after authority, project
resolution and quota admission, and they do not receive the caller signal. A
disconnect does not cancel them, wait for them, or roll back a journal commit
that has already started. Admission re-checks the caller, including after
quota admission, so a disconnect in that gap does not start new durable work.
A provider or parse failure keeps its own error when the caller has also
aborted; HTTP 499 is only the caller-abort failure itself. Scheduled reminders,
background indexing and monitoring are unchanged because nothing global listens
for `request.close`.

Adapted from OpenClaw's caller-lifetime split. Pinned inspection:
v2026.9.5 `ec9c1a13db8938e5a3eaa51fca2e981cde2395a9` and v2026.9.6
`eb377ac59e6c9fd6c7705028034812becf00271b`. The AsyncLocalStorage work scope,
retry supervisor, gateway and voice runtime were not imported. No live provider
or deployment proof.

See [acquisition and provenance](architecture/openclaw-acquisition-2026.9.5.md).

Next:

1. Scope durable provider quota accounting across processes.
2. Keep automatic model retries deferred until per-attempt cost and ambiguity
   controls exist.
3. Do not treat this cancellation path as voice, reminder, or monitoring
   cancellation.

## Credentials settings, Phase A (2026-09-24)

Settings is one HUD rail with four tabs: General, Credentials, Persistence, and Danger zone.
`GET /api/v1/settings/credentials` returns SHA-256 fingerprints, overlap flags, and loopback
versus fail-closed remote posture. The Credentials tab shows collapsed fingerprint chips and
runbook links. Generation stays on the loopback page `GET /settings/credentials`. That page does
not call `npx convex env set` and does not embed service-token digests. A missing service token
fails closed on the page and on dependent status. A missing approval token warns “Approvals
unavailable.” A delivery token that matches the service token is refused on the status card.

Next:

1. Keep Convex env changes operator-driven. Do not add a widget control that writes deployment env.
2. If a later Operations surface starts or stops `npm run start:http`, keep it off this page.
3. Phase B account sign-in stays out of Credentials. OIDC here is remote HTTP identity only.

End overlap does not trust caller `verify`. Credentials has no End dialog and no client gate.
`decideEndOverlap` returns `offered: false`, `executesRemoval: false`, no commands, and a
per-token `dangerHref` (`/settings/danger#service`, `#approval`, or `#delivery`). A
server-attested passing result only moves posture to guarding. The visible posture is Not
verified until this server attests a passing smoke result, and then it is Guarding. Neither
posture offers End. Those fragments land on the Danger cards. Removal stays on
`GET /settings/danger`, the only End path, after the typed confirmation. That page does not
wipe Convex owner data. Production HTTP and preview select credentials with
`captureCredentialsFromEnv`, not from `HttpAppConfig`, which has no delivery token.

## Settings → Persistence, phase A (2026-09-24)

Persistence is the third tab on the single Settings rail (General, Credentials, Persistence, Danger zone). It reads `PERSISTENCE_PROVIDER` and a health glance, and wraps `npm run backup` (classic and archive v4). v4 stays labeled Partial / JSON-only. Export warns that archives must not contain service tokens. Convex blocks v4 export. Classic restore requires the empty-target confirmation. v4 restore requires `--allow-partial`. Resume is a separate action. Service tokens are redacted. No provider switch, JSON fallback, merge, or restore-drill button. Credentials end-overlap and digests stay off this tab.

See [persistence settings](operators/persistence-settings.md).

Next:

1. Keep the page a projection of the CLI. Do not add a second restore implementation.
2. When the three absent v4 groups land, stop forcing the partial label only after the manifest itself is `complete`.
3. Do not expose Convex schema deploys or ownership changes on this page.

## Verification failure routes to repair (2026-09-23, #550)

`DEV_TRANSITION_VERIFYING_TO_REPAIR_REQUIRED` now uses the trusted evidence
boundary. Repair admits a worker checkpoint recorded as failed, including one
with no commit SHA, or blocking verification evidence for the current head. A
missing checkpoint, a successful worker without blocking evidence, or a clean
result stays in `VERIFYING`. A clean receipt contradicts a failed checkpoint
and is refused. A clean review still cannot enter repair.
The pure kernel does not decide these gates; the Convex commit is the proof.
This does not clear the automation-blocked label or run a live verification
provider.

## Governed external operation boundary (2026-09-23)

`GovernedExternalOperation` is the adapter a later Temporal activity must call
for one external effect. It stages through the existing ToolAction service and
executes only through `ToolExecutionService`, which already claims single-use
actions (including the ΩΣ gate) or verifies reusable actions, writes receipts,
and schedules external reconciliation. Omega claim refusals now map to
`not-authorized` or `approval-expired` instead of `approval-consumed`, because
those refusals do not write the claim. The adapter rejects a PolicyEngine
allowlist, the fail-open in-memory gates, an unclassified consumption policy,
and any non-external tool. `createGovernedExternalOperationFromEnv` returns
null unless Convex persistence is selected. No new approval system, Temporal
workflow, or GitHub merge activity was added.

See [the boundary note](architecture/governed-external-operation.md).

Preview Temporal (#572) now calls this adapter for `quotes:send` only
(`executeGovernedQuoteSend`). The activity refuses when
`createGovernedExternalOperationFromEnv()` returns null, does not approve,
rejects a PolicyEngine allowlist through the stable boundary, and returns an
indeterminate receipt without a second provider send. `mergePR` stays the
file-backed mock. A worker kill after the controlled `sendPrepared` accept
is proven by `tests/pass/quote-send-crash-recovery.test.ts`: the retry
observes `retry-blocked-pending-reconciliation` and the accept count stays 1.
That seam is the test-only file gate
(`TEMPORAL_PASS_GOVERNED_QUOTE_SEND_DIR`), not a live Convex deployment.
Live Microsoft Graph commissioning remains unproven.

Next:

1. Commission `quotes:send` against a dev Convex deployment without live mail,
   then repeat the crash proof there. Do not contact Microsoft Graph until
   Benny authorises Outlook commissioning.
2. Leave `verifyExecutionEligibility` without a second ΩΣ check; Omega
   contracts remain single-use and are gated inside `claimSingleUseExecution`.

## S4 closed component and risk restore (2026-09-23)

The existing unregistered S4 adapter now restores current component and risk
rows with the projects, notes, four-kind memory history, and rejected
`notes.create` actions it already admitted. Components require an empty
`attributes` object and a closed same-project `parentComponentId` graph. Risks
require canonical text and integer likelihood/consequence scores from 1 to 5.
Logical ids stay verbatim, so `UuidRemapper` is not used. Convex physical ids
stay on the existing table-scoped identity list. Verification returns
`completeness: partial` and `verifiedGroups: []`. `export-v4` does not seal
`notesAndEvidence`.

Still refused: non-empty component attributes, constraints, tasks, events,
tool execution receipts, external reconciliations, development bindings, omega
rows, and every live approval or lease. See
[the S4 restore slice](architecture/backup-v4-s4-restore-slice.md).

Next:

1. Classify a producer-specific component-attribute or constraint-value subset,
   or stop at this boundary until one exists.
2. Inert receipt and reconciliation restore, still without sealing the group.
3. Keep development and omega edges out until they can be restored with the
   closed terminal orchestration subset in one empty target.

## Backup id remapper (2026-09-23)

`src/backup/uuidRemapper.ts` is the old→new id map for paths that mint ids on
restore. Repeated lookups stay stable. `remapFields` / `remapArrayFields`
touch only named fields. `translateKnown` is the existing assistant-state walk
(replace a string only when it is already mapped). JSON empty-target restore
mints task and reminder ids through it, and v3 backup restore binds
store-assigned build ids before rewriting `buildLogs.buildId` and
`upgrades.buildId`.

Decisions: one remapper instance is not shared across tasks and reminders,
because those collections may reuse an id string; assistant state still keeps
the reminder id when they collide. Archive v4 is unchanged and still writes
logical business ids verbatim. `CROSS_DOMAIN_REFERENCE_FIELDS` names the
foreign keys a later minting restore must thread through this helper. It does
not add those domains to the v3 archive.

Not in this slice: clients, quotes, invoices, projects, properties, enquiries,
and errands in the v3 provider archive; `notesAndEvidence`; Convex mutation
restore (it keeps its own known-id walk); invoice payment ids; enquiry
attachment refs.

Next:

1. When a minting restore of the JSON business stores is actually required,
   bind or remap every primary id, then `remapCrossDomainReferences`, and fail
   closed on an unknown foreign key. Do not bolt that onto v4's verbatim write.
2. Point the Convex assistant-state restore at the same known-id rule without
   importing Node-only backup code into a mutation, if that duplication starts
   to drift.
3. Do not point `notesAndEvidence` logical ids at `UuidRemapper`. The isolated
   S4 subset preserves them; the archive group stays unsealed.

## HTTP and Convex rate limits (2026-09-23)

`@fastify/rate-limit` is registered on the Nest Fastify adapter in
`createJarvisHttpApp`. Loopback defaults to 1000 requests per 60 seconds
(`JARVIS_HTTP_RATE_LIMIT_MAX`, `JARVIS_HTTP_RATE_LIMIT_WINDOW_MS`). When the
remote gateway is enabled, the plugin uses the existing
`JARVIS_RATE_LIMIT_*` budget and the gateway hook does not keep a second
counter. Exceeded requests return problem+json 429 with `Retry-After`.
Invalid HTTP limit configuration fails closed at startup.

`@convex-dev/rate-limiter` is installed from `convex/convex.config.ts`.
New `developmentState.recordModelInvocation` events consume a fixed window
per owner and provider (`JARVIS_CONVEX_MODEL_INVOCATION_RATE` default 120,
period default 60 seconds). Replays of the same event do not consume a unit.
Exhaustion throws `{ kind: "RateLimited", retryAfter }` with `retryAfter` in
milliseconds. `retryAfterHeaderSeconds` converts that wait for an HTTP
`Retry-After` header.

Not changed: missions, transitions, approvals, orchestration leases, backup,
jarvis-console-01, or the isolated-ingress commissioning process. Outbound
Graph and model HTTP quotas are not wired to this Convex window. The HTTP
limiter keeps at most 10000 live client keys in the current process and
rejects a new key when that map is full. No live deployment was run.

## S5 terminal orchestration restore (2026-09-23)

Isolated Convex adapter for closed terminal orchestration history only.
`backupS5.capture` reads owner-scoped runs, steps, and reconciliations without
validating terminal shape. `restoreS5TerminalOrchestration` is an unregistered
helper: empty application database, typed physical-id maps, logical ids kept.
Restore admits succeeded/failed runs, non-retryable terminal steps with no live
lease fields, and non-pending reconciliations whose trigger payload is on the
producer allowlist. Verification returns `completeness: partial` and
`verifiedGroups: []`. Tests prove idempotent `beginRun` replay and that
`markStepRunning` / `retryFailedStep` cannot restart restored rows.

This does not cover `notesAndEvidence`. It does not restore queued, running, or
indeterminate runs, retryable failures, live leases, pending reconciliations,
unclassified trigger payloads, `directCreateReceipts`, `internalActionResults`,
or external effect receipts. `export-v4` is unchanged, so written archives stay
partial and full recovery still refuses them. No archive group is sealed.

See [the v4 contract](architecture/backup-v4-contract.md) S5 section.

## Policy subjectVersion and transitionCommitted (2026-09-23)

Policy ordering reuses the policy aggregate's `subjectVersion`. Approvals
snapshot it as `policySubjectVersion`; there is no second `sequenceNumber`.
An approval is consumed when its bound transition commits
(`transitionCommitted`). That is not mission `COMPLETE`, which stays the
ΩΣ-only state. `PENDING_ONLY` invalidation skips consumed approvals.
`affectedApprovals: "ALL"` is admissible in this phase only at risk class 3
with an audit trail. Rate limits, dual confirmation, and a counted blast
radius are not implemented.

The development merge commit copies `policySubjectVersion` from the approved
tool-action arguments and refuses the transition when that snapshot is missing.
A committed transition event records `approvalTransitionCommitted: true`.
No live provider or deployment was run.

## OpenClaw Retry-After and MCP deadlines (2026-09-23)

Provider throttling no longer schedules the next reconciliation attempt earlier
than a parsed Retry-After. Microsoft Graph 429 responses accept delta-seconds,
including values above the previous 300 second drop, and IMF-fixdate values
measured from an injected clock. A past date is an elapsed wait of zero. Junk
and obsolete date forms still produce no provider minimum. A delay that cannot
be represented as a safe future timestamp escalates as
`provider-retry-after-unschedulable` instead of being shortened. Local
exponential backoff remains a separate floor and is still capped by `maxRetryMs`.

The MCP preview's `JarvisApiClient` now aborts every backend call at 30 seconds
by default, or `JARVIS_MCP_BACKEND_DEADLINE_MS` when set to an integer from 1
to 120000. An invalid setting fails closed at configuration. Closing the MCP
HTTP response before it finishes cancels the outbound call. This does not roll
back a Jarvis HTTP mutation that has already been accepted. Totality
caller-disconnect cancellation is the separate 2026-09-23 section above.
Durable cross-process quotas are still open.

No live Microsoft Graph request, ChatGPT session, or deployment was run.

## OpenClaw provider resource guards (2026-09-20, #574)

Acquired portable patterns from OpenClaw v2026.9.5, pinned to
`ec9c1a13db8938e5a3eaa51fca2e981cde2395a9`. Totality admission now counts each
production adapter's complete serialized request, including stored project
context, instructions, routing and schema. The incoming request remains
independently bounded. Both model clients use a 1 MiB streaming response cap and
keep their timeout active through body consumption. Oversized inputs fail before
dispatch; response overflow fails without a retry or staged memory. No new
runtime dependency, authority or persistent state was added.

Review follow-up requires every injected reasoner to expose its full wire
serializer and rejects missing serializers before dispatch. The Totality 413
contract describes its configured request limits independently of backup limits.

See [acquisition and provenance](architecture/openclaw-acquisition-2026.9.5.md)
for the retained MIT licence, adopted patterns, failure-first regressions and
components deferred after inspection. Exact candidate verification belongs to
the draft PR; this entry does not establish live-provider or deployment proof.

Provider-directed Retry-After minimum waits and MCP backend deadlines are
implemented by the 2026-09-23 follow-up above. Totality caller-disconnect
cancellation is the later section at the top of this roadmap. The remaining
bounded candidate is durable provider quota accounting across processes.
Automatic model retries need per-attempt cost and ambiguity controls before
adoption. Existing Temporal and deployment PR ownership is unchanged.

## Maintenance notification repair (2026-09-16, #548)

Run `35058594031` correctly deferred #522 and #553 for base drift, but its
diagnostic PR comments failed with HTTP 403. The trusted prepare job now requests
`pull-requests: write` instead of `issues: write`; contents and checks remain
read-only, and the isolated reviewer receives no write permission. A regression
asserts the complete coordinator permission set and trusted checkout boundary.

The earlier #553 publisher failure is a separate development-backend mismatch:
run `34944213898` reached the durable verification-evidence write, but the
configured development deployment does not expose
`developmentEvidence:recordDevelopmentEvidence`. The subsequent new review run
`34944398486` was correctly refused as an existing exact-candidate attempt;
`34959648275` supplied an empty fingerprint and was also correctly refused.
No retry budget, candidate binding, mission lock or durable checkpoint was reset.
The #552 mission remains `VERIFYING` at version 5, bound to #553 head
`21ea7e6b50c7915bd69e0d6c9075ff40fc884a2d`; the published head is now
`734c7f11a86760de3fbcd16bd093181011623447`. A branch update alone cannot satisfy
that checkpoint. The existing admission path refuses a new worker from
`VERIFYING`; neither a fabricated review nor a direct checkpoint rewrite is a
valid recovery.

Next: obtain owner-controlled deployment/reconciliation of the missing development
function, refresh #553 through its existing autonomous owner with a matching
durable checkpoint, then collect fresh CI, independent review and Jarvis evidence.
The notification fix itself requires owner merge before the trusted main workflow
can demonstrate successful bot comment publication. No live dashboard or runtime
configuration was changed by this maintenance repair.

## Concurrent recovery and authentication hardening (2026-09-15, #548)

Reproduced and repaired two runtime failure classes:

- A core or domain JSON reader could capture corrupt bytes, then quarantine a
  valid replacement published by another writer. Corruption recovery now takes
  the existing writer lock and re-reads before moving anything. Healthy reads
  remain lock-free; locked writers and snapshots reuse their held lock. Tests
  cover all three core read methods and all 25 business/memory read entry points.
- Concurrent OIDC verification downloaded the same JWKS eight times for eight
  callers. Downloads now share one pending promise, cleared on success or failure.
  Regressions cover cold and expired caches, rotated keys and recovery after a
  failed download, using signed tokens.

No persisted schema, archive format or endpoint contract changes. Full checks,
independent review and the Jarvis gate are recorded against the draft PR head.
These repairs do not establish production or external-provider evidence.

Next: assess directory-entry durability after the shared JSON publisher's rename
and concurrent stale-lock reclamation; both need fault/recovery evidence before
claiming a fix. Complete the separately tracked production recovery engineering
and commissioning work in #307; retain the partial-v4 restore limitations.

## Audit findings and JSON write repair (2026-09-15)

Fault audit of the TypeScript runtime found one high-confidence production defect in this candidate: domain JSON stores (`jsonInvoiceStore` and the other `json*Store.ts` writers) published files with `open(..., "w")`, no `0o600`, and no `fsync`. Core state, backups, and token files already used exclusive `wx` + `0o600` + `sync`. On a typical umask of `022` that made invoices, clients, quotes and related business files world-readable, and a crash could leave a truncated file after rename.

Fix: shared `writePrivateJsonFile` in `src/persistence/atomicJsonFile.ts`, used by the thirteen domain JSON stores and `JSONPersistence`. Tests force umask `0` and assert `0o600`, plus leftover temp cleanup when rename fails.

Not fixed here (already open PRs or documented limitations):

- High / already in flight: spoofable `X-Forwarded-Proto` (#542); invoice payment without `Idempotency-Key` (#543); stale "five" safety-category status copy (#540).
- High / documented: v3 restore and `importMemoryStores` are not atomic across memory domains; v3 export reads through forgiving store `list()` which can coerce or drop malformed rows.
- Medium: JSON stores skip malformed rows instead of quarantining; JSON `buildId` is not existence-checked (Convex is); MCP preview HTTP has no caller auth on loopback.
- Auth/token HTTP guards, secret redaction, OIDC verification, MCP operation↔OpenAPI parity, and v4 restore guards were reviewed and not found broken.

This file is a living record for the autonomous engineering sessions working on
Jarvis: current state, what changed recently, and what to pick up next. Update
it at the end of every session.

## Dependabot compatibility repair (2026-09-14)

- Runtime and compiler constraints are declared in `typescript/package.json`;
  update grouping and the Node type hold live in `.github/dependabot.yml`.
- Separate major upgrades from the root production/development dependency groups;
  keep `@types/node` on the Node 24 runtime line.
- PR #522 retains the Redocly CLI, convex-test, ESLint and typescript-eslint
  updates while retaining TypeScript 6.0.3 and Node 24 types.
- PR #520 separately retains Fastify and Zod updates while keeping the MCP Apps
  1.x API until an intentional SDK 2 migration.
- Next: migrate MCP Apps with the split SDK 2 packages and protocol tests; revisit
  TypeScript 7 once the lint toolchain supports its compiler API and peer range.
- Fresh CI is required for each repaired head before the owner merge decision.

## Standing Development review repair (2026-09-15)

PR #537's recovery classifier now refuses missing, unknown and contradictory
diagnostic stages instead of coercing them into retry authority. Guarded source
changes require added lines in their corresponding module test; unrelated area
tests, deleted tests and rename-only changes cannot satisfy the guard. Both
defects were reproduced before repair. The two-retry budget, independent review,
owner merge and deployment boundaries remain unchanged.

Implementation and regression sources: `.github/automation/autobuild-recovery.mjs`,
`.github/automation/autobuild-recovery.test.mjs`,
`.github/automation/validate-autobuild.mjs` and
`.github/automation/validate-autobuild.test.mjs`. Test filenames and keyword scans
do not prove behavioral correctness. Current-head checks and independent Jarvis
review remain required before Benny's merge decision. No live issue execution or
deployment is established by these local repairs.

Independent review also exposed retry-budget persistence ordering, stale-run
recovery and contradictory verification-result gaps. The workflow now records
the retry before unblocking, refuses source-run replays, and confirms a complete
bounded provider history before changing eligibility. The classifier validates
verification outcomes against build/publication state. Executable workflow
regressions cover the reproduced failures.

## Review artifact regression follow-up (2026-09-15)

After PR #541 merged, its test-only follow-up adds a regression combining a
root `result.json` with one and then two valid named segment directories, asserting
that neither layout retains any receipts. This closes the explicit mixed-layout
coverage gap; the publisher implementation is unchanged. The test-only candidate
requires fresh full verification, Claude review and maintained PASS before Benny's
merge decision. See `.github/automation/pr-maintenance-workflow.test.mjs` and
`.github/workflows/jarvis-pr-maintenance.yml` for the exercised authority path.

## Outlook current-main integration (2026-09-14)

Current base is `6b6ced5e5c3c32ca0eb9d06fbd56d73dac7acddc`. Benny has
merged the documented-context planner (#534), base-drift diagnostics (#532),
Sentry tooling (#527) and server-clock repairs (#535/#536). The held Outlook
source map can now use the trusted planner. This integration preserves both
sets of documentation and requires fresh exact-head proof and review. The
following paragraphs retain the earlier implementation/review history.

PR #482's integration with main `40393d04` preserves its separate personal and
business Outlook runtime and the current verification controls. The package
script conflict retains both `outlook` onboarding and main's single-worker
Convex test scheduling; the main lockfile is unchanged. Existing focused
runtime tests prove sender binding, OAuth isolation and uncertain-effect
reconciliation. Fresh full verification and independent review are recorded on
the existing PR before Benny's merge decision. #293/#294/#297 remain open for
approved live consent and provider evidence; no Microsoft effect is performed.

Jarvis review of integration head `cbcb09b` found a valid foreign-pagination
test gap. The mock now records every requested URI and fails if the foreign
target is invoked, even when setup later rejects and creates nothing. A temporary
guard-bypass mutation passes the old test and fails the repaired test; the intact
guard passes. Collection reads also select `HashTable` explicitly. The Microsoft
SDK already defaults to that type; the review's claimed `PSCustomObject` default
was incorrect. Fresh exact-head full verification and re-review remain required.

The next review found relative setup paths and an unclear unsupported-platform
failure. Setup now rejects non-absolute paths before filesystem/provider effects.
Browser onboarding explicitly requires POSIX ownership support before inspecting
the credential directory or starting consent; native Windows ACL storage remains
unsupported. The owner/private-directory guard is preserved. Regressions prove
both rejections occur before external actions; full verification and reviews
are recorded against the resulting PR head.

Further review exposed two pagination-test false positives: incomplete first-page
principal/grant records rejected even when later pages were ignored. The fixtures
now put complete exact records on the first page and ambiguity on the second,
assert the second-page request and reject configuration/grant advancement.
Ignoring every nextLink passes both old tests and fails both strengthened tests;
normal pagination passes. The evidence matrix distinguishes the integration merge
from the cumulative Outlook implementation and later repairs. Runtime ambiguous
collection rejection is unchanged.

The next runtime hardening increment explicitly rejects unsupported setup
platforms before filesystem/Graph effects, serves the registered localhost OAuth
callback through both IPv4/IPv6 loopback sockets, and closes partially bound
listeners before consent. Initial credentials now use the existing token store's
private temporary-file/fsync mechanism with atomic no-clobber publication (the
same hard-link pattern already used by JSON locking). Regression tests reproduce
partial-write/fsync leftovers before the repair and prove their absence after it,
plus concurrent creation, both callback families and partial listener cleanup.
All live provider and production gates remain open; exact-SHA full/review evidence
is recorded on the PR.

## Sentry commissioning tooling — #303 (2026-09-14)

The bounded development CLI reuses the existing commissioning app, API-client
error/measurement path and native Sentry envelope transport. An optional delivery
observer exposes accepted, rejected and indeterminate transport outcomes while
ordinary telemetry remains best-effort. The CLI requires explicit development
configuration and a clean source checkout, emits two synthetic observations,
and reports event IDs without DSNs, tokens or payloads. Late acceptance cannot
rewrite a timed-out observation; responses may arrive in either order.

Issue #303 is now closed with [Claude's provider-readback evidence](https://github.com/Benny3840RG/Jarvis/issues/303#issuecomment-5658528064)
for source `40393d04a31db81b2802199e3f234e99b4085464`: the synthetic error,
latency/failure spans, release/environment identity, redaction inspection and
issue-alert trigger were observed in Sentry. That proof exercised the existing
runtime directly; it does not claim this new CLI was used or that the aggregate
metric-alert thresholds fired. No provider probe was repeated during integration.
See [the commissioning runbook](operators/sentry-commissioning.md). Next: fresh
verification and independent Claude/Jarvis review of #527 against current main,
then Benny merge. Production authority remains separate.

## Live Work review repair (2026-09-14)

Benny merged PR #502 as `e9b76439dd0afdf0846a872c74ff16af89524626`.
Issue #398 is now closed with owner-recorded live merge evidence. The following
paragraphs preserve the earlier review history and do not reopen those gates.

Earlier review record: Review run `34736290718` exposed two reproduced defects: CRLF
objectives made the read projection unavailable, and accepted multiline
objectives escaped terminal row framing. The adapter now canonicalizes CRLF;
terminal rendering flattens line breaks before clipping both objective rows.
Claude's independent review also identified duplicate mission labels. The stable
`issue` node now displays ISSUE/unavailable rather than presenting mission
progress or subject IDs as provider issue evidence.
Stored objectives and completion authority are unchanged. Regression evidence
and remaining gates are recorded in the production completion ledger.

Next: full candidate verification, Claude review, then current Jarvis PASS.
Jarvis run `34795454961` returned 15 passes and one context request for an
unrelated notes-route description. That correction is removed from #502's scope;
the notes documentation follow-up must include its existing handler/test context
and independently establish the execute route. The blocked result is preserved,
and the narrowed candidate requires new verification and review.
Priority 1 issue #398 still requires owner activation/readback and an ordinary
PR drill; PR #526's green review alone does not establish live enforcement.
Priority 2 commissioning and Priority 3–4 recovery/orchestration gates remain
open; this rendering repair does not complete them.

## Recovery engineering update (2026-09-11)

The bounded recovery candidate now captures existing S4 evidence and mutable-quote
inventories and proves the supported closed subset through ordinary stores. Its
joint primitive uses one Convex transaction, exact shared rows, typed identities,
and actual JSON business digests. It remains partial and unregistered for restore.
The archive payload/marker coordinator, remaining effect/history domains, blobs
and real provider recovery drills are still engineering work; external account
gates do not make these local gaps complete. See
`docs/architecture/backup-v4-s4-restore-slice.md` for exact support and limits.

## PR handover work (2026-09-10)

- Added trusted automatic advisory PR review with isolated reviewer/publication
  jobs and exact head/base/CI evidence binding. Same-repository PRs receive review;
  only authentic approved builder candidates receive automatic repair authority.
- Extended the existing builder with two-attempt, same-PR repairs. Cumulative
  forbidden-path/content guards, trusted controls, owner merge and queue locking
  remain enforced. Candidate verification now authenticates every required producer.
- Hardened post-merge GitHub evidence and merged-head reconciliation. Missing or
  neutral/skipped checks, wrong producers and different reviewed heads fail closed.
- Added a development-only executable post-merge completion command that loads
  existing durable bindings before using the established Omega gateway.
- Local validation is recorded in the Phase 1 working ledger. Live activation is
  pending this control-plane PR landing and the drill in
  `docs/operations/pr-maintenance.md`; no live completion is inferred here.
- Added durable Actions admission, isolated worker-lease supervision, head-bound
  verification/review checkpoints, owner ToolAction proposal and post-merge
  completion scheduling. Issue acceptance criteria stay unverified until real
  independent evidence is recorded through the existing Omega authority.
- Next: deploy the bridge to the authorised development runtime, configure its
  credentials/explicit uncertainty decisions, and run an owner-approved live
  issue through the full handover. Local tests do not close commissioning.

## Current state (2026-09-08)

- `npm run check` (hygiene + `tsc` + ESLint + Prettier + OpenAPI lint + Node
  tests + Convex/vitest tests) passes cleanly: 1174 Node tests, 0 failures.
- The codebase is mature and broad: a maintained TypeScript CLI plus HTTP and
  private ChatGPT/MCP adapters, a Totality reasoning/approval system, and a
  full trade-business domain layer (clients, quotes, invoices, projects,
  properties, enquiries, errands, assets, builds, upgrades, business
  settings, preferences) each with parallel JSON and Convex-backed stores.
- No `TODO`/`FIXME` markers exist in `src/`.
- There is a separate, tightly-controlled autobuild/queue automation system
  (`.github/workflows/jarvis-autobuild.yml` and friends) with its own bounded
  worker, draft-PR-only publication, and exact-candidate verification. Issues
  scoped to that control plane (currently #462, #472, #473) are written for
  that dedicated worker, not for a general autonomous session — leave those
  alone unless explicitly asked to pick one up.
- Several open GitHub issues (#293, #294, #297, #302, #303, #306, #307, #324)
  are external commissioning gates (Outlook OAuth, Sentry, PostHog, a real
  OIDC provider, production deployment approval). These need operator-supplied
  credentials/decisions and are not actionable by an autonomous coding session.

## Outlook separate connections (2026-09-09)

- Added opt-in named personal/business Outlook connections with separate app IDs,
  tenant-pinned business authority, token files and per-connection caches.
- Quote approvals explicitly bind the sender configuration; durable references
  route sends/reconciliation to the same account after restart. No fallback.
- Added browser PKCE onboarding, read-only verification and an operator setup
  script for separate registrations and single-user business consent. It does not
  relax tenant policy, enable the runtime, send customer email or deploy.
- Live Microsoft provisioning, both mailbox sign-ins, and per-account governed
  draft/send/reconciliation evidence remain outstanding (#293/#294/#297).
- See `docs/runbooks/outlook-delegated-oauth.md` for setup and migration boundaries.

## Production reconciliation (2026-09-11)

Base: `fae9949fc1f9d1ce15729608384a6d32ec40b8cb` (PR #501).

- Archive v4 captures core, memory, business records and settings. The isolated
  restore verifier reads ordinary stores and verifies references and digests.
  The old S1-only/S2-next status is superseded by merged #492 and #501.
- Complete recovery remains unavailable: notes/evidence, durable orchestration,
  quote aggregates/delivery history and artifact recovery still need capture,
  domain-aware restoration and read-back proof. Group presence alone is not proof.
- Development Live Work is being completed on the existing Convex/HTTP/MCP path.
  Idle, unavailable and ambiguous selection are distinct; ΩΣ readiness cannot
  commit COMPLETE. Current ΩΣ storage does not persist residual uncertainty,
  so the read-only query honestly reports that missing readiness input.
- Current evidence and remaining commissioning gates are recorded in
  [the production ledger](../../docs/operations/production-completion-ledger.md).

## This session's work

**Development specification validation.** Empty or whitespace-only GitHub issue
titles are now rejected with the machine-readable `TITLE_EMPTY` reason, while
surrounding whitespace on valid titles remains normalized before hashing.

**Backup/restore coverage gap (priority area 7).** `npm run backup` only ever
covered `state`/`tasks`/`reminders` (`src/backup/backup.ts`), even though the
app has grown 13 more JSON-backed domains living in their own files under
`data/` (`jarvis-clients.json`, `jarvis-quotes.json`, `jarvis-invoices.json`,
`jarvis-projects.json`, `jarvis-properties.json`, `jarvis-enquiries.json`,
`jarvis-errands.json`, `jarvis-assets.json`, `jarvis-builds.json`,
`jarvis-build-logs.json`, `jarvis-upgrades.json`,
`jarvis-business-settings.json`, `jarvis-preferences.json`). A disaster or a
bad restore would have silently dropped almost all real business data.

Fixed in this session, backup archive version bumped 2 -> 3:

- `builds`, `buildLogs`, `upgrades`, `assets`, and `preferences` — the exact
  five-domain "memory store" bundle `npm run import:convex` already treats as
  one unit (`src/importer/importMemoryStores.ts`) — are now included in
  export/verify/restore. `runBackup.ts` wires provider-aware (JSON or Convex,
  per `PERSISTENCE_PROVIDER`) stores for all five.
- `buildLogs.buildId` and `upgrades.buildId` reference `builds.id`. Restore
  regenerates build ids (stores don't accept a caller-supplied id) and remaps
  those references through an old-id -> new-id map, verified by a
  content-signature check (`assertRestoredMemoryStores` in `backup.ts`).
- Fixed a related, confirmed bug in `importMemoryStores.ts`: it copied
  `buildId` verbatim from source to target without remapping, so a real
  `npm run import:convex` run would silently orphan every build log/upgrade
  (the existing test's `buildId: "b-1"` literal never matched a real created
  build's id, which is how this went uncaught). Now fixed with the same
  remap approach, plus a regression test and a fail-closed check for a
  build log/upgrade referencing an unknown build id.
- Legacy v1/v2 archives still parse fine (the five new fields default to
  empty); restoring one doesn't require supplying memory stores. Restoring a
  v3 archive that _does_ contain memory-domain records without supplying
  memory stores is refused rather than silently dropping that data.
- 17 tests in `tests/backup.test.ts` (up from 10), including a real
  JSON-file end-to-end round trip, a non-empty-target refusal per domain, and
  malformed-record rejection. `tests/importMemoryStores.test.ts` covers the
  buildId-remap fix.

**Known limitation, documented in code and README:** unlike the atomic
state/tasks/reminders restore, restoring the five memory domains is NOT
atomic — it's one `add()` call per record (same limitation
`importMemoryStores.ts` already had). A failure partway through a large
memory-domain restore can leave a partial set of records. This is
acceptable for now (up-front emptiness checks mean the only way to fail
partway through is a genuine store error, not a refused precondition) but
worth revisiting if backup restore becomes a routine disaster-recovery path
rather than an occasional operator action.

## Next steps

Provider Retry-After minimum waits and MCP backend deadlines shipped in the
2026-09-23 section above. They are not open work.

1. **Complete remaining archive v4 domains.** Core/memory and cross-referenced
   business records are implemented in v4. A closed terminal orchestration
   subset now restores through an isolated adapter (see the 2026-09-23 note):
   logical IDs kept, physical IDs mapped, empty destination required, no group
   seal. Still refused: `notesAndEvidence`, queued/running/indeterminate runs,
   retryable steps, live leases, pending reconciliations, unclassified trigger
   payloads, idempotency/effect receipts, and quote aggregate/blob recovery.
   Follow [the v4 contract](architecture/backup-v4-contract.md).
2. **Quote delivery / PDF artifact backup.** The delivery-attempt/outcome ledger
   is authoritative history, including failed and indeterminate outcomes;
   re-sending cannot restore it. PDF bytes are only conditionally regenerable
   from the full aggregate/revision snapshot, stored issuer/client/generatedAt
   and pinned renderer, with a verified digest. Blob backup remains in scope.
   See the [domain inventory](architecture/authoritative-domain-inventory.md)
   and [v4 contract](architecture/backup-v4-contract.md).
3. **Remaining OpenClaw guards.** Durable provider quota accounting across
   processes is the only piece still open; caller-disconnect cancellation
   shipped (2026-09-23 section above). Do not add automatic paid model
   retries until per-attempt cost and ambiguity controls exist.
4. **Convex test coverage measurement.** `npm run test:coverage` only
   instruments `tests/*.test.ts` and `jarvis-console-01/tests/*.test.ts` via
   Node's built-in coverage; the parallel `convex/*.test.ts` suite (running
   under vitest via `npm run test:convex`) isn't included in that report, so
   the coverage numbers for Convex-adjacent modules
   (`convexQuoteDeliveries.ts`, etc.) understate real coverage. Not urgent,
   but worth combining the two reports if coverage numbers start driving
   decisions. `test:coverage`'s own `&&` chain to `test:convex` has the same
   short-circuit-on-failure issue `test` had before the 2026-09-24 fix below;
   worth applying the same `concurrently` pattern there once combining the
   reports is actually undertaken.

## Notes for future sessions

- Before touching `.github/workflows/jarvis-autobuild.yml` or its automation
  policy tests, check whether the task is actually meant for the dedicated
  autobuild worker (see "Current state" above) — those issues carry very
  specific scope boundaries and evidence requirements that assume a
  different execution model than a general session.
- `PERSISTENCE_PROVIDER` (`json` default, or `convex`) governs builds,
  buildLogs, upgrades, assets, preferences, and notes the same way it governs
  core state/tasks/reminders — see `selectMemoryStore` in `src/http/app.ts`
  for the canonical per-domain provider-selection pattern; `runBackup.ts`'s
  `createMemoryStoresFromEnv()` mirrors it for the CLI.
- Business settings (`src/businessSettings/`) has no Convex-backed store yet
  (`JsonBusinessSettingsStore` only) — flag this if `PERSISTENCE_PROVIDER=convex`
  commissioning ever depends on it.

- Repaired the post-merge #491 handover findings: exact completion bindings, trusted check selection, non-poisoning retry observations, issue-bound repair provenance, guarded failed checkpoints and independently observed unpublished-worker recovery.
- Added stable completion pagination and finalisation after both durable authorities complete; retained explicit owner reconciliation for published/uncertain dead workers and stale, closed or terminal merge candidates. See `docs/operations/issue-493-owner-handoff.md`.
- Next: owner-approved control landing with #496, exact development commissioning, then #493's real build/review and separately approved merge/post-merge acceptance proof. No live lifecycle completion is claimed from regression tests.
- Development admission now selects an issue-specific uncertainty-budget variable; approving one issue cannot supply a default budget to another. Residual uncertainty and owner merge gates remain separate.
- Live PR-maintenance failures led to bounded, digest-checked prompt-file transport and the isolated publisher permission required for PR comments; model execution remains read-only.
- Removed the redundant reviewer `--skip-git-repo-check` argument after the live #493 review proved that the pinned Codex action already supplies it.

## Development merge observation compatibility

- Pin only GitHub PR-detail reads to API 2022-11-28 because 2026-03-10 removed `merge_commit_sha`; preserve actual provider SHA checks for reconciliation and completion. Other requests retain their current API version.
- Issue #493 live proof exposed the mismatch after a succeeded governed merge. Preserve the inconclusive observation; retry only after a fresh provider observation includes the actual merge SHA.
- Remove the completion observer self-dependency using exact workflow/app/commit/branch/event provenance; retain all required CI and unrelated-failure gates, plus prior inconclusive proofs.

## S4 bounded capture primitive (2026-09-11)

- Added owner-scoped, one-transaction raw Convex capture for all 17 S4 tables,
  preserving complete source rows and tagged Convex values with lossless checks.
- This is capture material only: no `notesAndEvidence` archive coverage or
  restored verification is credited. See [the S4 capture boundary](architecture/backup-v4-s4-capture.md).
- Next: inert empty-target restore, typed references (including S5 links),
  ordinary-store read-back and source/restored digest proof before integration.

- S4 isolated restore increment: projects/notes-only typed adapter, exact capture
  integrity/inventory checks, fresh application-database refusal, atomic schema-backed
  insertion, typed source-ID metadata and ordinary-store/digest readback. All other
  nonempty S4 tables fail closed; verification returns partial with no verified group.
  Remaining S4 logical/physical/opaque references are classified in
  `architecture/backup-v4-s4-restore-slice.md`; project memory and effect-history
  inertness plus S5 bindings remain required before whole-group coverage.

- S4 terminal project-memory increment: same isolated adapter now supports the four
  existing memory-record kinds, applied/rejected change sets and their exact typed
  memory audit history. Ordinary grouped/service reads and tagged digests verify
  restoration; replay tests prove no new records, revisions or audit writes. Active
  proposals, arbitrary payloads and effect/worker histories remain unsupported;
  whole-group coverage remains partial with no verified group.

### Outlook verification boundary follow-up — 2026-09-14

PR #482 now checks private current-user directory ownership before `verify`
reads or refreshes an existing credential, with failure-first coverage for
shared/writable and wrong-owner directories and a valid rotation control.
The runbook uses complete legacy environment-variable names. OpenAPI clarifies
that generic staging and tool-specific execution validation are separate;
named sender identity is checked against the active provider manifest at
execution, while legacy mode omits it. Microsoft SDK source confirms the
explicit Graph `HashTable` output is supported; that review finding is false.
Live Outlook commissioning and Benny's merge remain separate gates.

### Outlook serialized-token boundary repair — 2026-09-14

PR #482 repairs the shared token store's size mismatch: its existing 64 KiB
payload limit is preserved while the file-read bound now accounts for the
single newline appended by initial publication and rotation. ASCII and
multibyte maximum-size tokens round-trip; one-byte-over payloads remain
rejected without replacing an existing credential. The runbook distinguishes
legacy personal/business tenant settings from named connection configuration.
This remains offline repository proof; live commissioning and merge gates
are unchanged.

### Outlook single-stack callback follow-up — 2026-09-14

PR #482 now handles unavailable IPv4 and IPv6 families symmetrically, skipping
only a family not present in localhost resolution. Failure-first coverage
reproduces IPv6-only startup failure and verifies both single-stack cases;
required-family failures still close the existing listener before consent.
The PowerShell exit finding from run 34802974904 is false: executing a child
script with `&` returns control and its exit code to the calling script, as
proven in the actual PowerShell host. Existing harness assertions remain active.

### Outlook setup dependency boundary — 2026-09-14

PR #482 removes automatic PowerShell module installation from administrator
setup. It requires a preinstalled, operator-validated Microsoft.Graph.Authentication
2.36.1 distribution and explicitly imports that version. Missing or different
versions stop before setup state, module execution or administrator sign-in.
The version check does not claim package integrity; the runbook records the
separate trusted software provisioning prerequisite. All 31 offline provisioning
scenarios pass, including two regressions that fail on the old installer path.
Live OAuth and provider commissioning remain unproven.

### Outlook documentation review context — 2026-09-14

PR #482's runbook now names the authoritative provisioning, callback, token-store
and connection-composition files and their offline regressions. The source map
addresses the reviewer's explicit context request without changing runtime code
or treating documentation as provider evidence. Issue #533 repairs the existing
bounded planner's lookup of these paths and is now merged through #534.
Current Jarvis PASS remains unproven until this integrated candidate is evaluated.

### Review base-drift visibility — issue #529

The PR maintenance coordinator retains the exact-main review guard and records
base mismatches in an owner-visible GitHub comment. It reuses the existing
workflow and comment transport, recognizes its own diagnostic notice, updates
changed observations and leaves identical observations untouched. Bounded comment
reads, candidate re-observation and provider readback prevent false publication
claims. An unavailable notice does not stop another eligible candidate. The
trusted coordinator gains issue-write permission; the model remains read-only.
This comment is diagnostic and never grants review, scheduling, approval or
completion authority. Live notification proof awaits owner merge to main.

Next: independent Claude review, current Jarvis evaluation, then Benny's merge
decision and an observed stale-base notice from the maintained workflow.

### Documented implementation context — issue #533

PR #482's bounded review exposed an omitted documentation-to-code relationship.
The existing fetched-inventory resolver now follows explicit unambiguous local
paths from Markdown and retains both revision references. It does not fetch
external URLs, guess basenames, or create cross-code graph bridges through shared
documents. Regression coverage proves a separated documentation segment receives
its implementation while exact coverage and prompt limits remain intact. Missing
essential context still blocks.

Next: full verification, independent Claude review, current Jarvis evaluation,
then Benny merge before any live review claims can use the repaired planner.

## Outlook browser-launch deadline

The #482 maintained review found that a stalled URL-display callback could prevent the sign-in timeout from reaching cleanup. The minimal repair bounds launcher completion and code receipt together, including when a valid callback arrived first. Two offline regressions failed before the fix and now prove listener closure and no token/provider effects on expiry. Fresh review remains required; live #293/#294/#297 commissioning stays open.

## Single-artifact review publication compatibility

The pinned `actions/download-artifact` revision flattens one matched artifact into the destination even when `merge-multiple` is false. This blocked #540 after its sole reviewer returned valid evidence. The existing publisher now accepts that exact flat `result.json` layout only when its trusted manifest expects segment zero alone, while retaining named-directory loading for multiple artifacts. File/manifest byte bounds, regular-file checks, exact indices, run/attempt directory names and downstream manifest/prompt digest verification remain enforced. A failure-first test executes the actual workflow loader; negative fixtures cover mixed layouts, wrong indices/identities, oversized files, invalid JSON and symlinks. Local proof does not override the blocked provider result; fresh Claude review, maintained PASS and Benny merge remain required.

Implementation and proving coverage: `.github/workflows/jarvis-pr-maintenance.yml` and `.github/automation/pr-maintenance-workflow.test.mjs`. These exact changed files supply the flat/named artifact loader and its negative fixtures; review them together with these documentation claims.

### ACP governed consultation — dormant-first (PR H, commissioning slice)

ACP is wired into one real governed decision site — `GovernedExternalOperation.execute()`,
the external-effect choke point — under an explicit operating-mode policy, still
dormant-first. `src/acp/acpOperatingMode.ts` is the pure policy above the strict
`consultAcpPeer` primitive (which is unchanged): `disabled` never consults or
launches a worker; `advisory` consults for evidence only (proceeds even on a
`deny` or failure when governed authority is present, recording the disagreement/
failure) and can never grant authority or remove valid governed authority;
`required` adds a veto/availability gate (a `deny` or any classified failure
blocks a governed-approved action) but still cannot create authority. Failure
taxonomy (timeout/worker_crash/malformed_response/request_mismatch/
output_limit_exceeded/unavailable/internal_transport_error) is evidence, never
authority; unclassifiable → conservative `internal_transport_error`.

The governed-approval signal fed to the consultation is the ToolAction's
server-computed approval state (`state==="approved" && !isApprovalExpired`), a
non-consuming read — NOT the caller's `ToolAuthority`. It sits in front of the
existing atomic claim/eligibility gate in `ToolExecutionService`, which still
re-validates immediately before the effect, so ACP cannot manufacture authority,
a `required` block never invokes the provider or consumes a single-use approval,
and the final boundary stays race-safe. `src/acp/nolanAcpWorker.ts` is the minimal
worker reviewer adapter core (allow/deny/abstain only; no live model). Default
`JARVIS_ACP_MODE` unset ⇒ `disabled` ⇒ behaviour byte-identical to before;
rollback is config-level. `npm run check` green (2055 pass, 0 fail, 1 skipped).

Host commissioning (sandbox application, hostile egress probes, real worker
credential, dry-run, live canary) is NOT done — it requires the J-arvis host and
owner action, and is tracked UNVERIFIED/BLOCKED in
`docs/operations/acp-commissioning-evidence.md`. AUTH-INV-05 stays `planned`
(dormant, not live) — promoting it here would overclaim.

Next: owner review of the draft PR + commissioning evidence; if commissioning on
the host, apply the sandbox and provision a worker credential (Gate C/D) before
any narrow advisory canary (Gate E). Do not merge, deploy, or enable the canary
without Benny's explicit decision.
