/**
 * Spoken numbers for the job workbench ("eight", "a hundred", "one hundred and
 * twenty", "six and a half", "7.5", "$100").
 *
 * Deterministic and deliberately small: whole numbers up to 99,999 plus "and a
 * half" or a written decimal. Anything else returns `undefined` so the caller
 * asks instead of guessing (handover: "If recognition is uncertain, confirm the
 * figure").
 */

const UNITS: Record<string, number> = {
  zero: 0,
  one: 1,
  a: 1,
  an: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

/** Parse a whole spoken or written number. `undefined` when not exactly a number. */
export function parseSpokenNumber(text: string): number | undefined {
  const cleaned = text
    .toLowerCase()
    .replace(/[$,]/g, "")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    const value = Number(cleaned);
    return Number.isFinite(value) && value <= 99_999 ? value : undefined;
  }
  let words = cleaned.split(" ");
  let half = 0;
  const halfAt = words.join(" ").match(/^(.*) and a half$/);
  if (halfAt) {
    words = halfAt[1].split(" ");
    half = 0.5;
  } else if (cleaned === "half") {
    return 0.5;
  }
  const whole = parseWholeWords(words);
  return whole === undefined ? undefined : whole + half;
}

function parseWholeWords(words: readonly string[]): number | undefined {
  if (words.length === 1 && /^\d+$/.test(words[0])) return Number(words[0]);
  let total = 0;
  let current = 0;
  let sawNumber = false;
  let lastKind: "none" | "unit" | "tens" | "hundred" | "thousand" | "and" = "none";
  for (const word of words) {
    if (word === "and") {
      if (lastKind !== "hundred" && lastKind !== "thousand") return undefined;
      lastKind = "and";
      continue;
    }
    if (word in UNITS) {
      // "a"/"an" only make sense before hundred/thousand.
      if ((word === "a" || word === "an") && sawNumber) return undefined;
      if (lastKind === "unit") return undefined;
      if (lastKind === "tens" && UNITS[word] >= 10) return undefined;
      current += UNITS[word];
      lastKind = "unit";
      sawNumber = true;
      continue;
    }
    if (word in TENS) {
      if (lastKind === "unit" || lastKind === "tens") return undefined;
      current += TENS[word];
      lastKind = "tens";
      sawNumber = true;
      continue;
    }
    if (word === "hundred") {
      if (current >= 10 || lastKind === "hundred") return undefined;
      current = (current === 0 ? 1 : current) * 100;
      lastKind = "hundred";
      sawNumber = true;
      continue;
    }
    if (word === "thousand") {
      if (lastKind === "thousand" || total > 0) return undefined;
      total = (current === 0 ? 1 : current) * 1000;
      current = 0;
      lastKind = "thousand";
      sawNumber = true;
      continue;
    }
    return undefined;
  }
  if (!sawNumber || lastKind === "and") return undefined;
  // A bare "a" or "an" is not a number.
  if (words.length === 1 && (words[0] === "a" || words[0] === "an")) return undefined;
  return total + current;
}
