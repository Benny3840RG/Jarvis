# Voice conversation boundary

`VoiceController.dispatch` first awaits the existing `VoiceSession.handle` decision.
Only a final, wake-authorised `unrecognized` result with no pending confirmation
or clarification is offered to the optional `VoiceConversationService`. A null
service leaves voice responses unchanged. The model never receives a session
mutator, `ToolActionService`, hardware provider, or approval capability.

`VoiceConversationService` retains bounded user and assistant turns in a
`WeakMap` keyed by the existing `VoiceSession`. The registry's removal callback
clears and aborts that context on end, expiry, or eviction; the registry sweeps
expired sessions on an unref'd timer (default every 60 s) that exists only while
sessions exist, so expiry does not wait for another request and an idle registry
is never retained by a timer. `VoiceSessionRegistry.dispose()` (called when the
HTTP app closes) stops the timer and drops all sessions. A profile switch also clears it. A later final utterance on the
same session interrupts an in-flight reply, and the controller's liveness check
(same session, no pending confirmation or clarification) is re-run before every
query, every extra model call and the reply. For example, an unknown `Nolan how many unpaid invoices do I
have?` may prompt the model to call the single `voice_query` tool with
`client.unpaid-invoices`. The answer comes from `VoiceSession.readOnlyQuery`,
which uses the same provider and spoken result as the catalogue command.

NOLAN speaks the model's own answer (owner decision, 25 Dec 2026). Before that,
model text was never spoken, so every general question got a fixed refusal. The
model may make several read-only queries for one question; an unavailable source
goes back to it as a failed tool result so it can say what it could not check.
The Anthropic adapter also offers Anthropic-hosted web search for current facts.

What still holds, in code:

- The model has no capability to send, approve, confirm, cancel or actuate.
- A proposed change must be the turn's only tool use. It is refused after any
  query or web search, so a web page cannot talk the model into a change.
- Queries stay limited to the active profile's read-only catalogue.
- A reply over the limit ends at its last whole sentence (`speechDecision`).
- Speech starts before the reply is complete. When the page accepts
  `application/x-ndjson`, `ReplySpeaker` releases whole sentences as `{ say }`
  lines, then the usual response as `{ result }`. A sentence goes out only once
  the model has written past it, so a lone line before a tool call is not
  spoken. Something already spoken cannot be recalled: if the turn then fails,
  the page shows the failure notice after the part that was heard.
- NOLAN keeps a lasting memory (`VoiceMemory`): short facts Benny told him, in the
  existing preference store under the category `nolan-memory`. The model reaches
  it only through `remember` and `forget`. Both are refused once a web page or a
  business record has been read in that turn, so outside text cannot plant a
  memory. Other saved preferences are read to him but he cannot change them.
- Each turn lists what he really did earlier in the conversation (lookups, web
  searches, memory changes), because the message history holds words only.

What rests on instructions and the model, not code: that its wording matches the
query answers, that it never claims an action happened, and that it keeps client
details out of web searches. Treat a spoken business figure as a summary; the
records remain authoritative.

A wake-authorised question ("which quotes are still waiting?") that the command
grammar would refuse, or would answer with "which command did you mean?" between
read-only queries, goes to the conversation instead. Requests ("can you add…")
do not: they stay with the guarded grammar.

The Anthropic adapter is the only current reasoner. Configuration is explicit
opt-in, and its request loop, timeout, call quota, input size and spoken output
are bounded.
