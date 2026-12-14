/**
 * Wake-word gate for the always-listening NOLAN satellite.
 *
 * The satellite transcribes each spoken phrase locally and only passes on the
 * ones that start with the wake word, exactly like the HUD's Talk gate. It
 * sends the command without the wake word plus the whole heard phrase
 * (`heardTranscript`), and the server re-checks that phrase with its own
 * wake-word splitter before it treats the turn as wake-authorised. So this
 * gate can only ever be stricter than the server, never looser.
 *
 * Whisper writes punctuated sentences ("Nolan, add a task, buy bar oil.") and
 * sometimes a filler before the name ("Hey Nolan…"). Those are tidied into the
 * plain form the browser recogniser produces, so the existing voice grammar
 * reads both the same way.
 */

export const DEFAULT_WAKE_WORDS: readonly string[] = Object.freeze(["nolan", "jarvis"]);

/** One of these may come before the wake word: "hey Nolan", "okay Nolan". */
const LEADING_FILLERS: readonly string[] = Object.freeze([
  "hey",
  "hi",
  "ok",
  "okay",
  "oi",
  "yo",
  "right",
  "righto",
]);

export type WakePhraseOptions = Readonly<{
  /** Wake words the server accepts. The first one is used when an alias is heard. */
  wakeWords?: readonly string[];
  /**
   * Extra spellings the recogniser has been seen to produce for the wake word
   * (for example "nolen"). Heard aliases are rewritten to the first wake word.
   */
  aliases?: readonly string[];
}>;

export type WakeMatch =
  /** No wake word at the start: the phrase is not for NOLAN and is dropped. */
  | Readonly<{ status: "idle" }>
  /** The wake word alone, with no command after it. */
  | Readonly<{ status: "awake" }>
  | Readonly<{
      status: "command";
      /** The command without the wake word, casing kept. */
      transcript: string;
      /** The wake word and the command, as the server's splitter expects them. */
      heardTranscript: string;
    }>;

/**
 * Removes recogniser annotations and punctuation the voice grammar does not
 * expect: `[BLANK_AUDIO]`, `(wind blowing)`, `*music*`, commas, semicolons,
 * question and exclamation marks, and full stops that end a word. Decimal
 * points ("12.5"), apostrophes and hyphens are kept.
 */
export function tidyRecognisedText(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\*[^*]*\*/g, " ")
    .replace(/[,;!?"“”]/g, " ")
    .replace(/\.(?!\d)/g, " ")
    .replace(/:(?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function capitalise(word: string): string {
  return word.length === 0 ? word : word[0]!.toUpperCase() + word.slice(1);
}

function normaliseWord(word: string): string {
  return word.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
}

/** Decides whether a transcribed phrase is addressed to NOLAN. */
export function matchWakePhrase(raw: string, options: WakePhraseOptions = {}): WakeMatch {
  const wakeWords = (options.wakeWords ?? DEFAULT_WAKE_WORDS).map(normaliseWord).filter(Boolean);
  if (wakeWords.length === 0) return { status: "idle" };
  const aliases = (options.aliases ?? []).map(normaliseWord).filter(Boolean);

  const words = tidyRecognisedText(raw).split(" ").filter(Boolean);
  let index = 0;
  if (words.length > 1 && LEADING_FILLERS.includes(normaliseWord(words[0]!))) index = 1;
  const first = words[index];
  if (first === undefined) return { status: "idle" };
  const heard = normaliseWord(first);
  // A possessive or contraction ("Nolan's") is a different word, not a wake.
  let wake: string | undefined;
  if (wakeWords.includes(heard)) wake = heard;
  else if (aliases.includes(heard)) wake = wakeWords[0];
  if (wake === undefined) return { status: "idle" };

  const rest = words
    .slice(index + 1)
    .join(" ")
    .trim();
  if (rest.length === 0) return { status: "awake" };
  // A second wake word straight after the first ("Nolan Nolan …") is dropped once.
  const restWords = rest.split(" ");
  const repeated = normaliseWord(restWords[0]!) === wake;
  if (repeated && restWords.length === 1) return { status: "awake" };
  const command = repeated ? restWords.slice(1).join(" ") : rest;
  return {
    status: "command",
    transcript: command,
    heardTranscript: `${capitalise(wake)} ${command}`,
  };
}
