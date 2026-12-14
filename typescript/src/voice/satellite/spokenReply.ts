/**
 * What the NOLAN satellite says back after a voice turn.
 *
 * The voice API answers with a structured dispatch, not a sentence; the HUD
 * page turns it into words in the browser (`describeVoiceDispatch` in
 * `src/mcp/hud/script.js`). The satellite has no page, so this is the same
 * wording for the spoken half of those replies, kept short because it is read
 * out loud. Anything unexpected gets a neutral line rather than a guess.
 */

type Capture = Readonly<{
  title?: unknown;
  outcome?: unknown;
  recipient?: unknown;
  dueAt?: unknown;
  dueTimezone?: unknown;
}>;

/** " Friday at 9:00 am" in the reminder's own time zone, or "" when no time is set. */
export function spokenDue(capture: Capture): string {
  if (typeof capture.dueAt !== "number" || typeof capture.dueTimezone !== "string") return "";
  try {
    // Built from parts: ICU versions disagree on whether a comma or "at" joins day and time.
    const parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: capture.dueTimezone,
      weekday: "long",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(new Date(capture.dueAt));
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((entry) => entry.type === type)?.value ?? "";
    const dayPeriod = part("dayPeriod").toLowerCase();
    return ` ${part("weekday")} at ${part("hour")}:${part("minute")}${dayPeriod ? ` ${dayPeriod}` : ""}`;
  } catch {
    return "";
  }
}

/** The read-back question, matching the HUD's wording for each staged write. */
function readBackLine(key: string, capture: Capture): string {
  const title = text(capture.title);
  switch (key) {
    case "tasks:create":
      return `Add task ${title}`;
    case "reminders:create":
      return `Add reminder ${title}${spokenDue(capture)}`;
    case "errands:create":
      return `Add errand ${title}`;
    case "tasks:complete":
    case "errands:complete":
      return `Mark ${title} done`;
    case "reminders:cancel":
      return `Cancel reminder ${title}`;
    case "reminders:reschedule":
      return `Move reminder ${title} to${spokenDue(capture) || " the new time"}`;
    case "errands:remove":
      return `Remove errand ${title} from the list`;
    case "quotes:markSent":
      return `Mark quote ${title} as sent to ${text(capture.recipient) || "the client"}`;
    case "quotes:recordOutcome":
      return `Mark quote ${title} ${capture.outcome === "accepted" ? "accepted" : "declined"}`;
    default:
      return `Go ahead with ${title}`;
  }
}

export type SatelliteDispatch = Readonly<{
  decision?: unknown;
  command?: unknown;
  capture?: unknown;
  toolActionId?: unknown;
  undoExpiresAt?: unknown;
  reason?: unknown;
  answer?: unknown;
  reply?: unknown;
  conversationReason?: unknown;
}>;

const CONVERSATION_NOTICES: Readonly<Record<string, string>> = Object.freeze({
  "provider-error": "Sorry, I couldn't think that through just now. Try again?",
  refused: "Sorry, I can't help with that one.",
  "rate-limited": "I've hit my limit for a bit. Try again a little later.",
  "too-long": "That's a bit long for me. Can you say it shorter?",
  "reply-too-long": "That answer's too long to read out. Try asking for a bit less.",
  unavailable: "Sorry, I can't check that right now.",
  timeout: "Sorry, that took too long. Try again?",
  "tool-limit": "That's a few questions at once. Try one at a time.",
  ungrounded: "Sorry, I didn't quite get that. Can you say it another way?",
});

const FIXED_REPLIES: Readonly<Record<string, string>> = Object.freeze({
  empty: "I didn't hear anything.",
  unrecognized: "Sorry, I didn't catch that.",
  "query-unavailable": "Sorry, I can't check that right now.",
  "awaiting-confirmation": "Shall I go ahead? Say Nolan confirm, or Nolan cancel.",
  "confirmation-not-pending": "There's nothing waiting to confirm.",
  "confirmation-expired": "That took too long, so I dropped it. Say it again?",
  cancelled: "Okay, cancelled.",
  proposed: "Okay. That's waiting for your approval.",
  "actuation-unavailable": "I can't reach that device right now, so I didn't do anything.",
  actuated: "Done.",
  "actuation-failed": "That didn't work, so nothing changed.",
  "undo-unavailable": "There's nothing to undo.",
  ambiguous: "That could mean a couple of things. Say a bit more?",
  "completion-unresolved": "Nothing changed.",
});

/** Said when the turn could not reach Jarvis at all. */
export const UNREACHABLE_REPLY = "Sorry, I can't reach Jarvis right now.";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function proposesKey(command: unknown): string {
  const proposes = asRecord(asRecord(command)?.proposes);
  return proposes ? `${text(proposes.tool)}:${text(proposes.operation)}` : "";
}

function savedLine(key: string, capture: Capture): string {
  const title = text(capture.title);
  switch (key) {
    case "tasks:create":
      return `Done. ${title} is on your list.`;
    case "reminders:create":
      return `Okay, I'll remind you: ${title}${spokenDue(capture)}.`;
    case "errands:create":
      return `Got it. ${title} is on your errands.`;
    case "tasks:complete":
      return `Nice. ${title} is done.`;
    case "errands:complete":
      return `Ticked off ${title}.`;
    case "quotes:recordOutcome":
      return capture.outcome === "accepted"
        ? `Nice one. Quote ${title} is marked accepted.`
        : `Okay. Quote ${title} is marked declined.`;
    case "quotes:markSent":
      return `Got it. Quote ${title} is marked as sent to ${text(capture.recipient) || "the client"}.`;
    default:
      return "Done.";
  }
}

function undoneLine(key: string, title: string): string {
  if (key === "quotes:recordOutcome") return `Okay, quote ${title} is open again.`;
  if (key === "quotes:markSent") return `Okay, quote ${title} is no longer marked as sent.`;
  if (key === "tasks:complete" || key === "errands:complete") {
    return `Okay, ${title} is back on the list.`;
  }
  return `Okay, I've taken ${title} off.`;
}

/** The sentence NOLAN speaks for one dispatch. Never empty. */
export function spokenReplyFor(dispatch: SatelliteDispatch | null | undefined): string {
  if (!dispatch) return "Hmm, something odd happened there.";
  const decision = text(dispatch.decision);
  const capture = asRecord(dispatch.capture) as Capture | null;
  const title = capture ? text(capture.title) : "";
  const key = proposesKey(dispatch.command);

  if (decision === "saved" && title) {
    const undo =
      typeof dispatch.undoExpiresAt === "number" && dispatch.undoExpiresAt > 0
        ? " Say Nolan undo to reverse it."
        : "";
    return savedLine(key, capture as Capture) + undo;
  }
  if (decision === "undone" && title) return undoneLine(key, title);
  if (decision === "undo-unavailable" || decision === "completion-unresolved") {
    const reason = text(dispatch.reason);
    return reason || (FIXED_REPLIES[decision] as string);
  }
  if (decision === "answered") {
    return text(dispatch.answer) || "Sorry, I couldn't get an answer for that just now.";
  }
  if (decision === "conversation") {
    return text(dispatch.reply) || "Sorry, I couldn't answer that just now.";
  }
  if (decision === "conversation-unavailable") {
    return (
      CONVERSATION_NOTICES[text(dispatch.conversationReason)] ??
      "Sorry, I couldn't answer that just now."
    );
  }
  if (decision === "awaiting-confirmation") {
    if (title)
      return `${readBackLine(key, capture as Capture)}? Say Nolan confirm, or Nolan cancel.`;
    const summary = text(asRecord(dispatch.command)?.summary).replace(/[.!?]+$/, "");
    if (summary) {
      const askWhat = summary.charAt(0).toLowerCase() + summary.slice(1);
      return `Do you want me to ${askWhat}? Say Nolan confirm, or Nolan cancel.`;
    }
  }
  if (decision === "proposed") {
    const reason = text(dispatch.reason);
    if (reason) return reason;
  }
  if (decision === "query-unavailable") {
    const reason = text(dispatch.reason);
    if (reason && !/no read-only query provider is connected/i.test(reason)) return reason;
  }
  return FIXED_REPLIES[decision] ?? "Hmm, something odd happened there.";
}
